'use strict';

// Global settings that are edited in the dashboard and stored in the database
// (in the existing gw_meta table, under one key), never in the environment.
//
//   maxConnections   how many connections may exist           1 to 50
//   maxMediaMb       the largest media file any connection    1 to 50
//                    may accept (each connection can choose a lower value)
//   webhookRetries   delivery attempts per webhook event      1 to 10
//
// Until the database is ready, or while nothing has been saved, the values that
// setting.js already holds (MAX_CONNECTIONS from the environment and the
// constants) are used. A saved value overrides them at runtime by updating the
// same fields of the setting object, so every existing reader keeps working.
//
// Downloaded media is always deleted after 7 minutes. That is fixed and is shown
// in the dashboard as read-only information.

const setting = require('../setting');
const db      = require('./db/pool');
const log     = require('./log');

const META_KEY = 'global_settings';
const RELOAD_MS = 60_000;

const RANGES = {
  maxConnections: { min: 1, max: 50 },
  maxMediaMb:     { min: 1, max: 50 },
  webhookRetries: { min: 1, max: 10 },
};

// The values this process started with. Used when nothing is saved.
const BOOT = {
  maxConnections: setting.MAX_CONNECTIONS,
  maxMediaMb:     setting.HARD_MAX_MEDIA_MB,
  webhookRetries: setting.WEBHOOK_RETRIES,
  defaultMediaMb: setting.DEFAULT_MAX_MEDIA_MB,
};

let timer = null;

function current() {
  return {
    maxConnections: setting.MAX_CONNECTIONS,
    maxMediaMb:     setting.HARD_MAX_MEDIA_MB,
    webhookRetries: setting.WEBHOOK_RETRIES,
  };
}

function clampInt(v, key) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.min(RANGES[key].max, Math.max(RANGES[key].min, n));
}

// Puts the values into the setting object. Anything missing or unusable keeps
// the value the process started with.
function apply(values) {
  const v = values && typeof values === 'object' ? values : {};
  const mc = clampInt(v.maxConnections, 'maxConnections');
  const mm = clampInt(v.maxMediaMb, 'maxMediaMb');
  const wr = clampInt(v.webhookRetries, 'webhookRetries');
  setting.MAX_CONNECTIONS     = mc === null ? BOOT.maxConnections : mc;
  setting.HARD_MAX_MEDIA_MB   = mm === null ? BOOT.maxMediaMb : mm;
  setting.DEFAULT_MAX_MEDIA_MB = Math.min(BOOT.defaultMediaMb, setting.HARD_MAX_MEDIA_MB);
  setting.WEBHOOK_RETRIES     = wr === null ? BOOT.webhookRetries : wr;
}

async function load() {
  try {
    const res = await db.query('SELECT value FROM gw_meta WHERE key = $1', [META_KEY]);
    if (res.rows.length) apply(JSON.parse(res.rows[0].value));
    else apply(null);
  } catch (err) {
    log.warn('Could not load the global settings; keeping the current values.', { message: err && err.message });
  }
}

// Strict validation for updates. Returns the full new set of values.
function validate(V, body) {
  if (!V.isPlainObject(body)) throw new V.ValidationError('The request body must be an object.');
  for (const k of Object.keys(body)) {
    if (!Object.prototype.hasOwnProperty.call(RANGES, k)) {
      throw new V.ValidationError(`Unknown setting \`${k}\`. Allowed: ${Object.keys(RANGES).join(', ')}.`);
    }
  }
  const out = current();
  for (const k of Object.keys(RANGES)) {
    if (body[k] !== undefined) out[k] = V.int(body[k], k, { min: RANGES[k].min, max: RANGES[k].max });
  }
  return out;
}

async function save(values) {
  await db.query(
    `INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [META_KEY, JSON.stringify(values)],
  );
  apply(values);
  return current();
}

function start() {
  if (timer) return;
  db.events.on('ready', () => { load(); });
  timer = setInterval(() => { if (db.isReady()) load(); }, RELOAD_MS);
  if (timer.unref) timer.unref();
}

module.exports = { start, load, save, validate, current, apply, RANGES, MEDIA_KEEP_MINUTES: Math.round(setting.MEDIA_LINK_TTL_SEC / 60) };
