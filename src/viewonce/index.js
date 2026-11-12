'use strict';

// View once capture (v1.6.1). Off for every connection until it is switched on in the dashboard.
//
// When it is on and a "view once" photo, video or voice note arrives, the gateway downloads it at
// once (WhatsApp lets the sender's device delete it after it is opened), encrypts it and keeps it
// until 24 hours after the time it was SENT, then deletes it for good. The owner can preview,
// download or delete it earlier from the View once page.
//
//   storage   encrypted (AES-256-GCM, key derived from ENCRYPTION_KEY) on the disk, or, when S3
//             storage is on in Settings and the file fits, encrypted in the owner's bucket. Either way
//             the stored bytes are unreadable without this gateway, and a file is only ever shown to
//             someone logged in to the dashboard.
//   expiry    expires_at = sent time + 24 hours, hard coded, never extended. The sweeper runs every
//             5 minutes and with the hourly retention sweep. Rows are also swept at 25 hours as a backstop.
//   limits    at most 25 MB per file (src/s3/limits.js ceiling), at most 200 items per connection.
//
// Message content (who sent it, which group) is kept only in the row, for the same 24 hours.

const crypto = require('crypto');
const fs     = require('fs');
const fsp    = require('fs/promises');
const path   = require('path');
const { downloadContentFromMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');

const db        = require('../db/pool');
const appCrypto = require('../crypto');
const log       = require('../log');
const L         = require('../s3/limits');

const HOUR = 3600 * 1000;
const KEEP_MS = 24 * HOUR;                 // from the time sent
const MAX_BYTES = L.HARD_MAX_FILE_MB * 1024 * 1024;
const MAX_ITEMS = 200;                     // per connection
const SWEEP_EVERY_MS = 5 * 60 * 1000;
const META_KEY = 'viewonce_cfg';
const DIR = path.join(__dirname, '../../data/viewonce');
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

const KINDS = { imageMessage: ['image', 'image/jpeg'], videoMessage: ['video', 'video/mp4'], audioMessage: ['audio', 'audio/ogg'] };
const SAFE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/3gpp', 'video/quicktime', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac']);
const ID = /^[a-f0-9]{32}$/;

let keyBuf = null;
const key = () => keyBuf || (keyBuf = appCrypto.deriveKey('gw-viewonce-v1'));

// iv(12) | tag(16) | ciphertext, bound to the item id so a blob cannot be swapped between items.
function seal(buf, id, part) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(`gw|viewonce|${id}|${part}`));
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
function open(buf, id, part) {
  const d = crypto.createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
  d.setAAD(Buffer.from(`gw|viewonce|${id}|${part}`));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

// ── Settings: which connections capture (gw_meta, configuration) ─────────────────────
let cfgCache = { at: 0, on: new Set() };
async function loadCfg(force) {
  if (!force && Date.now() - cfgCache.at < 15_000) return cfgCache.on;
  if (!db.isReady()) return cfgCache.on;
  try {
    const r = await db.query('SELECT value FROM gw_meta WHERE key = $1', [META_KEY]);
    const v = r.rows.length ? JSON.parse(r.rows[0].value) : {};
    cfgCache = { at: Date.now(), on: new Set(Array.isArray(v.on) ? v.on.filter((x) => typeof x === 'string') : []) };
  } catch (err) { log.debug('View once settings could not be read.', { message: err && err.message }); }
  return cfgCache.on;
}
const isOn = (connId) => cfgCache.on.has(connId);
async function setEnabled(connId, enabled) {
  const on = new Set(await loadCfg(true));
  if (enabled) on.add(connId); else on.delete(connId);
  await db.query(
    `INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [META_KEY, JSON.stringify({ on: [...on] })]);
  cfgCache = { at: Date.now(), on };
  return enabled;
}

// ── Detecting a view once message ───────────────────────────────────────────────────
// Returns { kind, media, mimetype } or null. Both forms exist: the wrapper messages, and the
// `viewOnce` flag on the media itself.
function detect(m) {
  if (!m || typeof m !== 'object') return null;
  let cur = m, wrapped = false;
  for (let i = 0; i < 6 && cur; i++) {
    const w = cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension;
    if (w && w.message) { cur = w.message; wrapped = true; continue; }
    const e = cur.ephemeralMessage || cur.deviceSentMessage || cur.documentWithCaptionMessage;
    if (e && e.message) { cur = e.message; continue; }
    break;
  }
  for (const k of Object.keys(KINDS)) {
    const media = cur[k];
    if (media && (wrapped || media.viewOnce === true)) return { kind: KINDS[k][0], media, mimetype: String(media.mimetype || KINDS[k][1]).split(';')[0].trim().toLowerCase(), baileysType: KINDS[k][0] };
  }
  return null;
}

const toMs = (ts) => {
  let n = typeof ts === 'object' && ts ? (typeof ts.toNumber === 'function' ? ts.toNumber() : ts.low || 0) : Number(ts);
  return Number.isFinite(n) && n > 0 ? n * 1000 : Date.now();
};

// ── Capture ──────────────────────────────────────────────────────────────────────
const inFlight = new Set();
const groupNames = new Map();   // group jid -> { name, at }, memory only, 30 minutes

async function groupName(sock, jid) {
  const c = groupNames.get(jid);
  if (c && Date.now() - c.at < 30 * 60_000) return c.name;
  try {
    const md = await sock.groupMetadata(jid);
    const name = String((md && md.subject) || '').slice(0, 120) || null;
    groupNames.set(jid, { name, at: Date.now() });
    if (groupNames.size > 500) groupNames.delete(groupNames.keys().next().value);
    return name;
  } catch { return null; }
}

// who: { phone } resolved by the handler. Never throws.
async function capture(sock, connId, message, who = {}) {
  const id = crypto.randomBytes(16).toString('hex');
  try {
    if (!db.isReady()) return null;
    const hit = detect(message.message);
    if (!hit) return null;
    const mid = message.key && message.key.id;
    if (!mid || inFlight.has(`${connId}:${mid}`)) return null;
    inFlight.add(`${connId}:${mid}`);
    try {
      const sentAt = toMs(message.messageTimestamp);
      const expiresAt = sentAt + KEEP_MS;
      if (expiresAt <= Date.now()) return null;                    // older than 24 hours: nothing to keep
      const declared = Number((hit.media.fileLength && typeof hit.media.fileLength.toNumber === 'function') ? hit.media.fileLength.toNumber() : hit.media.fileLength) || 0;
      if (declared > MAX_BYTES) { log.info('A view once file was too large to keep.', { mb: Math.round(declared / 1048576) }); return null; }
      const dup = await db.query('SELECT 1 FROM gw_viewonce WHERE connection_id = $1 AND message_id = $2', [connId, mid]);
      if (dup.rows.length) return null;
      const cnt = await db.query('SELECT COUNT(*)::int AS n FROM gw_viewonce WHERE connection_id = $1', [connId]);
      if (cnt.rows[0].n >= MAX_ITEMS) { log.warn('View once storage for this connection is full (200 items). Delete some to keep new ones.'); return null; }

      const chunks = []; let total = 0;
      const stream = await downloadContentFromMessage(hit.media, hit.baileysType);
      for await (const c of stream) { total += c.length; if (total > MAX_BYTES) return null; chunks.push(c); }
      const plain = Buffer.concat(chunks);
      if (!plain.length) return null;

      const jid = jidNormalizedUser(message.key.remoteJid);
      const isGroup = jid.endsWith('@g.us');
      const senderJid = jidNormalizedUser(message.key.participant || jid);
      const thumbRaw = hit.media.jpegThumbnail;
      const thumb = thumbRaw && thumbRaw.length && thumbRaw.length < 64 * 1024 ? seal(Buffer.from(thumbRaw), id, 'thumb') : null;
      const sealed = seal(plain, id, 'file');

      // Where it goes: the owner's bucket when S3 is on and it fits, otherwise the disk. A failure in
      // the bucket falls back to the disk so the file is never lost.
      let storage = 'disk', s3Key = null;
      try {
        const om = require('../objectMedia');
        const cfg = await om.admit(sealed.length);
        if (cfg) { const up = await om.put(cfg, { buffer: sealed, ext: 'bin', mimetype: 'application/octet-stream', purpose: 'viewonce', ttlMs: Math.max(60_000, expiresAt - Date.now() + HOUR) }); storage = 's3'; s3Key = up.key; }
      } catch (err) { log.debug('A view once file could not go to S3, keeping it on the disk.', { message: err && err.message }); }
      if (storage === 'disk') { const tmp = path.join(DIR, `${id}.part`); await fsp.writeFile(tmp, sealed, { mode: 0o600 }); await fsp.rename(tmp, path.join(DIR, `${id}.bin`)); }

      const caption = String(hit.media.caption || '').slice(0, 500) || null;
      try {
        await db.query(
          `INSERT INTO gw_viewonce (id, connection_id, message_id, kind, mimetype, size, caption, sender_jid, sender_name, sender_phone,
                                    chat_jid, chat_name, is_group, sent_at, expires_at, storage, s3_key, thumb)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [id, connId, mid, hit.kind, SAFE_TYPES.has(hit.mimetype) ? hit.mimetype : 'application/octet-stream', plain.length, caption,
            senderJid, String(message.pushName || '').slice(0, 120) || null, who.phone ? String(who.phone).slice(0, 40) : null,
            jid, isGroup ? await groupName(sock, jid) : null, isGroup, new Date(sentAt).toISOString(), new Date(expiresAt).toISOString(), storage, s3Key, thumb]);
      } catch (err) {
        await removeBlob({ id, storage, s3_key: s3Key }).catch(() => {});
        throw err;
      }
      return id;
    } finally { inFlight.delete(`${connId}:${message.key.id}`); }
  } catch (err) {
    log.warn('A view once message could not be kept.', { message: err && err.message });
    return null;
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────────
const SHAPE = (r) => ({
  id: r.id, kind: r.kind, mimetype: r.mimetype, size: Number(r.size), caption: r.caption,
  sender: { jid: r.sender_jid, name: r.sender_name, phone: r.sender_phone },
  chat: { jid: r.chat_jid, isGroup: r.is_group, name: r.is_group ? (r.chat_name || 'Group') : 'Private chat' },
  sentAt: new Date(r.sent_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(),
  hasThumb: !!r.has_thumb, storage: r.storage,
});

async function list(connId, { kind, limit = 100 } = {}) {
  const k = ['image', 'video', 'audio'].includes(kind) ? kind : null;
  const r = await db.query(
    `SELECT id, kind, mimetype, size, caption, sender_jid, sender_name, sender_phone, chat_jid, chat_name, is_group, sent_at, expires_at, storage,
            (thumb IS NOT NULL) AS has_thumb
       FROM gw_viewonce WHERE connection_id = $1 AND expires_at > now() AND ($2::text IS NULL OR kind = $2)
      ORDER BY sent_at DESC LIMIT $3`, [connId, k, Math.min(200, Math.max(1, Number(limit) || 100))]);
  return r.rows.map(SHAPE);
}

async function getRow(connId, id) {
  if (!ID.test(String(id))) return null;
  const r = await db.query('SELECT * FROM gw_viewonce WHERE id = $1 AND connection_id = $2 AND expires_at > now()', [id, connId]);
  return r.rows[0] || null;
}

async function readBlob(row) {
  if (row.storage === 's3') {
    const cfg = await require('../s3/config').get();
    return require('../s3/client').getObject(cfg, row.s3_key, MAX_BYTES + 1024);
  }
  return fsp.readFile(path.join(DIR, `${row.id}.bin`));
}
async function file(row) { return open(await readBlob(row), row.id, 'file'); }
function thumb(row) { return row.thumb ? open(row.thumb, row.id, 'thumb') : null; }

// ── Deleting ─────────────────────────────────────────────────────────────────────
async function removeBlob(row) {
  if (row.storage === 's3' || row.s3_key) {
    try { await require('../objectMedia').remove(row.s3_key); } catch (err) { log.warn('A view once file could not be deleted from S3 yet. The S3 sweeper retries.', { message: err && err.message }); }
  } else {
    await fsp.unlink(path.join(DIR, `${row.id}.bin`)).catch(() => {});
  }
}
async function remove(connId, id) {
  const row = await getRow(connId, id);
  if (!row) return false;
  await removeBlob(row);
  await db.query('DELETE FROM gw_viewonce WHERE id = $1', [row.id]);
  return true;
}
async function removeAll(connId) {
  const rows = (await db.query('SELECT id, storage, s3_key FROM gw_viewonce WHERE connection_id = $1', [connId])).rows;
  for (const r of rows) await removeBlob(r);
  await db.query('DELETE FROM gw_viewonce WHERE connection_id = $1', [connId]);
  return rows.length;
}

// Everything past its time: file, then row. Also disk files that have no row (a crash between steps).
let sweeping = false;
async function sweep() {
  if (sweeping || !db.isReady()) return 0;
  sweeping = true;
  let n = 0;
  try {
    const rows = (await db.query('SELECT id, storage, s3_key FROM gw_viewonce WHERE expires_at <= now() ORDER BY expires_at LIMIT 200')).rows;
    for (const r of rows) { await removeBlob(r); await db.query('DELETE FROM gw_viewonce WHERE id = $1', [r.id]); n++; }
    const known = new Set((await db.query(`SELECT id FROM gw_viewonce WHERE storage = 'disk'`)).rows.map((x) => x.id));
    for (const f of await fsp.readdir(DIR).catch(() => [])) {
      const m = /^([a-f0-9]{32})\.(bin|part)$/.exec(f);
      if (!m) continue;
      const fp = path.join(DIR, f);
      const st = await fsp.stat(fp).catch(() => null);
      if (st && !known.has(m[1]) && Date.now() - st.mtimeMs > 10 * 60_000) { await fsp.unlink(fp).catch(() => {}); n++; }
    }
  } catch (err) { log.warn('The view once sweep failed.', { message: err && err.message }); }
  finally { sweeping = false; }
  return n;
}

let timer = null;
function start() {
  if (timer) return;
  loadCfg(true).catch(() => {});
  db.events.on('ready', () => { loadCfg(true).catch(() => {}); sweep(); });
  timer = setInterval(() => { sweep(); loadCfg(true).catch(() => {}); }, SWEEP_EVERY_MS);
  if (timer.unref) timer.unref();
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { start, stop, isOn, loadCfg, setEnabled, detect, capture, list, getRow, file, thumb, remove, removeAll, sweep, SAFE_TYPES, KEEP_MS, MAX_BYTES, MAX_ITEMS, ID, _seal: seal, _open: open };
