'use strict';

// The S3 storage settings, stored once for the whole gateway in gw_meta (key
// s3_config). The secret access key is encrypted with AES-256-GCM (src/crypto.js)
// and is never returned by any route. Every number is clamped to the hard
// ceilings in ./limits.js, so a bad value can never exceed them.

const db        = require('../db/pool');
const appCrypto = require('../crypto');
const log       = require('../log');
const setting   = require('../../setting');
const L         = require('./limits');

const META_KEY = 's3_config';
const SECRET_AAD = 'gw|meta|s3_secret';
const CACHE_MS = 30_000;

const KEYS = ['enabled', 'endpoint', 'region', 'bucket', 'accessKeyId', 'secretAccessKey', 'publicUrl', 'forcePathStyle', 'maxFileMb', 'retentionDays', 'maxTotalMb'];

const defaults = () => ({
  enabled: false, endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', secretAccessKey: '', publicUrl: '',
  forcePathStyle: true, maxFileMb: L.DEFAULT_FILE_MB, retentionDays: L.DEFAULT_DAYS, maxTotalMb: L.DEFAULT_TOTAL_MB,
});

const clamp = (v, min, max, fallback) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };

// Lenient: used for what is read back from the database.
function normalize(raw) {
  const d = defaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: r.enabled === true,
    endpoint: typeof r.endpoint === 'string' ? r.endpoint : '',
    region: typeof r.region === 'string' && r.region ? r.region : d.region,
    bucket: typeof r.bucket === 'string' ? r.bucket : '',
    accessKeyId: typeof r.accessKeyId === 'string' ? r.accessKeyId : '',
    secretAccessKey: typeof r.secretAccessKey === 'string' ? r.secretAccessKey : '',
    publicUrl: typeof r.publicUrl === 'string' ? r.publicUrl : '',
    forcePathStyle: r.forcePathStyle !== false,
    maxFileMb: clamp(r.maxFileMb, 1, L.HARD_MAX_FILE_MB, d.maxFileMb),
    retentionDays: clamp(r.retentionDays, 1, L.HARD_MAX_DAYS, d.retentionDays),
    maxTotalMb: clamp(r.maxTotalMb, 1, L.HARD_MAX_TOTAL_MB, d.maxTotalMb),
  };
}

const hasCredentials = (c) => !!(c && c.bucket && c.accessKeyId && c.secretAccessKey && c.region);
const isUsable = (c) => !!(c && c.enabled && hasCredentials(c));

function normalizeUrl(raw, name, V, { allowEmpty = true } = {}) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) { if (allowEmpty) return ''; throw new V.ValidationError(`\`${name}\` is required.`); }
  let u;
  try { u = new URL(s); } catch { throw new V.ValidationError(`\`${name}\` must be a full address such as https://s3.example.com.`); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !setting.IS_PRODUCTION)) throw new V.ValidationError(`\`${name}\` must start with https://.`);
  if (u.username || u.password) throw new V.ValidationError(`\`${name}\` must not contain a user name or password.`);
  if (u.search || u.hash) throw new V.ValidationError(`\`${name}\` must not contain a query or a fragment.`);
  const path = u.pathname.replace(/\/+$/, '');
  if (name === 'endpoint' && path) throw new V.ValidationError('`endpoint` must be only the host, for example https://s3.example.com, without a path.');
  return `${u.protocol}//${u.host}${path}`;
}

// Strict: used for updates from the dashboard. `current` supplies the saved secret when none is sent.
function validate(V, body, current) {
  if (!V.isPlainObject(body)) throw new V.ValidationError('The request body must be an object.');
  for (const k of Object.keys(body)) if (!KEYS.includes(k)) throw new V.ValidationError(`Unknown setting \`${k}\`. Allowed: ${KEYS.join(', ')}.`);
  const out = { ...normalize(current) };
  if (body.endpoint !== undefined) out.endpoint = normalizeUrl(body.endpoint, 'endpoint', V);
  if (body.publicUrl !== undefined) out.publicUrl = normalizeUrl(body.publicUrl, 'publicUrl', V);
  if (body.region !== undefined) {
    const s = String(body.region).trim();
    if (!/^[a-z0-9][a-z0-9-]{1,30}$/i.test(s)) throw new V.ValidationError('`region` must be letters, digits and dashes, for example us-east-1 (or auto for Cloudflare R2).');
    out.region = s;
  }
  if (body.bucket !== undefined) {
    const s = String(body.bucket).trim();
    if (s && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(s)) throw new V.ValidationError('`bucket` must be 3 to 63 characters: lower case letters, digits, dots and dashes.');
    out.bucket = s;
  }
  if (body.accessKeyId !== undefined) {
    const s = String(body.accessKeyId).trim();
    if (s && !/^[A-Za-z0-9_\-+=/.]{4,128}$/.test(s)) throw new V.ValidationError('`accessKeyId` has characters that are not allowed.');
    out.accessKeyId = s;
  }
  // An empty secret means "keep the one that is saved".
  if (body.secretAccessKey !== undefined && String(body.secretAccessKey) !== '') {
    const s = String(body.secretAccessKey).trim();
    if (s.length < 8 || s.length > 256 || /\s/.test(s)) throw new V.ValidationError('`secretAccessKey` must be 8 to 256 characters without spaces.');
    out.secretAccessKey = s;
  }
  if (body.forcePathStyle !== undefined) out.forcePathStyle = V.bool(body.forcePathStyle, 'forcePathStyle', true);
  if (body.maxFileMb !== undefined) out.maxFileMb = V.int(body.maxFileMb, 'maxFileMb', { min: 1, max: L.HARD_MAX_FILE_MB });
  if (body.retentionDays !== undefined) out.retentionDays = V.int(body.retentionDays, 'retentionDays', { min: 1, max: L.HARD_MAX_DAYS });
  if (body.maxTotalMb !== undefined) out.maxTotalMb = V.int(body.maxTotalMb, 'maxTotalMb', { min: 1, max: L.HARD_MAX_TOTAL_MB });
  if (body.enabled !== undefined) out.enabled = V.bool(body.enabled, 'enabled', false);
  if (out.enabled && !hasCredentials(out)) throw new V.ValidationError('Fill in the bucket, access key ID, secret access key and region before turning S3 storage on.');
  return out;
}

function publicView(c) {
  const n = normalize(c);
  return {
    enabled: n.enabled, configured: hasCredentials(n), endpoint: n.endpoint, region: n.region, bucket: n.bucket,
    accessKeyId: n.accessKeyId, secretSet: !!n.secretAccessKey, publicUrl: n.publicUrl, forcePathStyle: n.forcePathStyle,
    maxFileMb: n.maxFileMb, retentionDays: n.retentionDays, maxTotalMb: n.maxTotalMb,
  };
}

function limits() {
  return { maxFileMb: L.HARD_MAX_FILE_MB, retentionDays: L.HARD_MAX_DAYS, maxTotalMb: L.HARD_MAX_TOTAL_MB, defaults: { maxFileMb: L.DEFAULT_FILE_MB, retentionDays: L.DEFAULT_DAYS, maxTotalMb: L.DEFAULT_TOTAL_MB } };
}

let cache = { at: 0, cfg: null, loaded: false };
function invalidate() { cache = { at: 0, cfg: null, loaded: false }; }

async function load() {
  const res = await db.query('SELECT value FROM gw_meta WHERE key = $1', [META_KEY]);
  if (!res.rows.length) return null;
  const raw = JSON.parse(res.rows[0].value);
  let secret = '';
  if (raw.secretEnc) {
    try { secret = appCrypto.decrypt(raw.secretEnc, SECRET_AAD); }
    catch { log.warn('The saved S3 secret could not be decrypted. Enter it again in Settings.'); }
  }
  return normalize({ ...raw, secretAccessKey: secret });
}

// The saved settings, or null when nothing is saved. Cached for 30 seconds.
async function get(force = false) {
  if (!force && cache.loaded && Date.now() - cache.at < CACHE_MS) return cache.cfg;
  if (!db.isReady()) return cache.cfg;
  try { cache = { at: Date.now(), cfg: await load(), loaded: true }; }
  catch (err) { log.warn('Could not load the S3 settings.', { message: err && err.message }); }
  return cache.cfg;
}

async function save(cfg) {
  const n = normalize(cfg);
  const { secretAccessKey, ...rest } = n;
  const stored = { ...rest, secretEnc: secretAccessKey ? appCrypto.encrypt(secretAccessKey, SECRET_AAD) : '' };
  await db.query(
    `INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [META_KEY, JSON.stringify(stored)],
  );
  cache = { at: Date.now(), cfg: n, loaded: true };
  return n;
}

async function clear() {
  await db.query('DELETE FROM gw_meta WHERE key = $1', [META_KEY]);
  invalidate();
}

module.exports = { get, save, clear, invalidate, validate, normalize, publicView, limits, hasCredentials, isUsable, defaults, KEYS };
