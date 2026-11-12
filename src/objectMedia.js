'use strict';

// S3 storage of media files (v1.6.0). When S3 is switched on in Settings, a
// downloaded inbound file is uploaded to the bucket and its webhook link lasts for
// the configured number of days (at most the hard ceiling in src/s3/limits.js),
// instead of the 7 minutes of the local link. If S3 is off, full, unreachable or
// the file is too large, nothing changes: the file keeps the normal local link.
//
//   links     with a Public URL set, the link is that address plus the object key.
//             Otherwise it is a gateway link, /media/s3_<id>.<ext>?exp=..&sig=.., signed
//             like the local links and valid until the object expires. It answers with a
//             redirect to a download address made for that one request (valid 5 minutes),
//             so the bucket can stay private and the link still lasts for days.
//   registry  every object is recorded in gw_s3_objects with its expiry. The sweeper
//             (every 5 minutes, and with the hourly retention sweep) deletes expired
//             objects from the bucket and then the row.
//   view once offload() also returns the bucket key, which the View once page records
//             so it can show and delete the same stored file (v1.6.2).

const fs     = require('fs/promises');
const crypto = require('crypto');

const setting   = require('../setting');
const db        = require('./db/pool');
const appCrypto = require('./crypto');
const log       = require('./log');
const cfgStore  = require('./s3/config');
const client    = require('./s3/client');
const L         = require('./s3/limits');

const MB = 1024 * 1024;
const DAY = 24 * 3600 * 1000;
const NAME = /^s3_([a-f0-9]{32})\.([a-z0-9]{1,8})$/;

let linkKey = null;
const key = () => linkKey || (linkKey = appCrypto.deriveKey('gw-media-link-v1'));
const sign = (name, exp) => crypto.createHmac('sha256', key()).update(`s3:${name}.${exp}`).digest('hex');

// ── Space accounting ───────────────────────────────────────────────────────────────
let used = { at: 0, bytes: 0, objects: 0 };
let reserved = 0;   // bytes of uploads in progress, so parallel uploads cannot overshoot the cap

async function refreshUsed(force) {
  if (!force && Date.now() - used.at < 30_000) return used;
  const r = await db.query('SELECT COALESCE(SUM(size), 0)::float8 AS bytes, COUNT(*)::int AS objects FROM gw_s3_objects');
  used = { at: Date.now(), bytes: Number(r.rows[0].bytes) || 0, objects: r.rows[0].objects || 0 };
  return used;
}

async function usage() {
  const cfg = await cfgStore.get();
  const u = await refreshUsed(true).catch(() => used);
  return { objects: u.objects, bytes: u.bytes, maxBytes: (cfg ? cfg.maxTotalMb : L.DEFAULT_TOTAL_MB) * MB };
}

let lastWarn = 0;
function warnOnce(msg, extra) {
  if (Date.now() - lastWarn < 60 * 60_000) return;
  lastWarn = Date.now();
  log.warn(msg, extra);
}

// ── Storing ──────────────────────────────────────────────────────────────────────
// Returns the cfg when a file of this size may go to S3 now, else null.
async function admit(size) {
  if (!db.isReady()) return null;
  const cfg = await cfgStore.get();
  if (!cfgStore.isUsable(cfg)) return null;
  if (size > cfg.maxFileMb * MB) return null;
  const u = await refreshUsed();
  if (u.bytes + reserved + size > cfg.maxTotalMb * MB) { warnOnce('S3 storage is full, so new files use the normal 7 minute link. Raise the total limit or wait for files to expire.'); return null; }
  return cfg;
}

// Uploads a buffer and records it. `purpose` is 'media' or 'viewonce'. Returns { id, key, expiresAt } or throws.
async function put(cfg, { buffer, ext, mimetype, purpose, ttlMs }) {
  const id = crypto.randomBytes(16).toString('hex');
  const objectKey = client.objectKey(purpose, id, ext);
  const expiresAt = Date.now() + ttlMs;
  reserved += buffer.length;
  try {
    // The row is written first: a crash after the upload can then never leave an object nobody knows about.
    await db.query('INSERT INTO gw_s3_objects (key, purpose, size, expires_at) VALUES ($1, $2, $3, $4)', [objectKey, purpose, buffer.length, new Date(expiresAt).toISOString()]);
    try { await client.putObject(cfg, objectKey, buffer, mimetype); }
    catch (err) { await db.query('DELETE FROM gw_s3_objects WHERE key = $1', [objectKey]).catch(() => {}); throw err; }
    used.bytes += buffer.length; used.objects += 1;
    return { id, key: objectKey, expiresAt };
  } finally { reserved -= buffer.length; }
}

async function remove(objectKey) {
  const cfg = await cfgStore.get();
  if (!cfgStore.hasCredentials(cfg)) throw new Error('S3 credentials are not saved.');
  await client.deleteObject(cfg, objectKey);
  await db.query('DELETE FROM gw_s3_objects WHERE key = $1', [objectKey]);
  used.at = 0;
}

// The webhook link of an uploaded media file.
function linkFor(cfg, up, ext) {
  if (cfg.publicUrl) return client.publicObjectUrl(cfg, up.key);
  const name = `s3_${up.id}.${ext}`;
  const exp = Math.floor(up.expiresAt / 1000);
  return `${setting.BASE_URL}/media/${name}?exp=${exp}&sig=${sign(name, exp)}`;
}

// Called by media.js with a file already on disk. Returns { url, expiresInSeconds, key } or null (keep the local link).
async function offload({ filePath, mimetype, ext, size }) {
  try {
    const cfg = await admit(size);
    if (!cfg) return null;
    const buffer = await fs.readFile(filePath);
    const up = await put(cfg, { buffer, ext, mimetype: mimetype || 'application/octet-stream', purpose: 'media', ttlMs: cfg.retentionDays * DAY });
    return { url: linkFor(cfg, up, ext), expiresInSeconds: Math.round((up.expiresAt - Date.now()) / 1000), key: up.key };
  } catch (err) {
    warnOnce('A file could not be sent to S3, so it uses the normal 7 minute link.', { message: err && err.message });
    return null;
  }
}

// ── Serving a gateway link ───────────────────────────────────────────────────
const GONE = { success: false, error: 'File expired and deleted. It was kept in storage for the configured number of days.' };

// GET /media/s3_<id>.<ext>?exp=..&sig=.. -> 302 to a short lived download address
async function serve(req, res) {
  const m = NAME.exec(req.params.name);
  if (!m) return res.status(404).end();
  const exp = Number(req.query.exp);
  const sigRaw = req.query.sig;
  if (!Number.isInteger(exp) || typeof sigRaw !== 'string' || !/^[a-f0-9]{64}$/.test(sigRaw)) return res.status(404).end();
  if (!crypto.timingSafeEqual(Buffer.from(sigRaw, 'hex'), Buffer.from(sign(req.params.name, exp), 'hex'))) return res.status(404).end();
  if (exp * 1000 < Date.now()) return res.status(410).json(GONE);
  const cfg = await cfgStore.get();
  if (!cfgStore.hasCredentials(cfg)) return res.status(503).json({ success: false, error: 'Storage is not available right now.' });
  const url = client.presignedGetUrl(cfg, client.objectKey('media', m[1], m[2]), L.PRESIGN_SECONDS);
  res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  return res.redirect(302, url);
}

// ── Expiry ──────────────────────────────────────────────────────────────────
let sweeping = false;
async function sweep() {
  if (sweeping || !db.isReady()) return 0;
  sweeping = true;
  let removed = 0;
  try {
    const rows = (await db.query('SELECT key FROM gw_s3_objects WHERE expires_at < now() ORDER BY expires_at LIMIT $1', [L.SWEEP_BATCH])).rows;
    if (!rows.length) return 0;
    const cfg = await cfgStore.get();
    if (!cfgStore.hasCredentials(cfg)) { warnOnce('Expired S3 files cannot be deleted because the S3 credentials are not saved.'); return 0; }
    for (const r of rows) {
      try { await client.deleteObject(cfg, r.key); await db.query('DELETE FROM gw_s3_objects WHERE key = $1', [r.key]); removed++; }
      catch (err) { warnOnce('An expired S3 file could not be deleted. It is tried again at the next sweep.', { message: err && err.message }); }
    }
    used.at = 0;
    return removed;
  } catch (err) {
    log.warn('The S3 expiry sweep failed.', { message: err && err.message });
    return removed;
  } finally { sweeping = false; }
}

let timer = null;
function start() {
  if (timer) return;
  timer = setInterval(() => { sweep(); }, L.SWEEP_EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { offload, put, remove, serve, sweep, start, usage, admit, linkFor, usedBytes: () => used.bytes, _internals: { sign, NAME } };
