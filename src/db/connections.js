'use strict';

// Data access for gw_connections plus a small in-memory registry used by the
// request path.
//
// The registry exists so authenticating an API request does not need a
// database round trip every time. It holds connection rows WITHOUT secrets:
// the API key is only ever kept as its SHA-256 hash, and the webhook signing
// secret is not in the registry at all (it is decrypted on demand).
//
// API key comparison is constant time: the hash of the presented key is
// compared against every stored hash with timingSafeEqual, with no early
// exit, so response time does not reveal which connection (if any) matched.

const crypto  = require('crypto');
const db      = require('./pool');
const appCrypto = require('../crypto');
const setting = require('../../setting');
const log     = require('../log');
const C       = require('../safety/constants');

const autoSettings = require('../autostatus/settings');
const batchSettings = require('../batching/settings');
const takeoverSettings = require('../takeover/settings');
const historySettings  = require('../history/settings');
const selfcmdSettings  = require('../selfcmd/settings');

const EVENT_TYPES = [
  'message.received', 'message.status', 'message.reaction', 'message.deleted',
  'message.edited', 'status.received', 'group.participants.update', 'group.updated',
  'call.received', 'contact.updated', 'presence.update',
  'status.auto_viewed', 'status.auto_liked',
  'chat.paused', 'chat.resumed',
];
// Event types added after v1.2.0. A connection saved before they existed has
// them switched on (default on) until its events list is saved again.
const NEW_EVENTS = ['status.auto_viewed', 'status.auto_liked'];
// Off by default for every connection. chat.paused and chat.resumed (v1.5.2) are
// deliberately NOT in NEW_EVENTS, so a connection saved before they existed does
// not get them switched on by the "events seen" rule: they stay off until a
// person turns them on.
const NOISY_EVENTS = ['presence.update', 'contact.updated', 'chat.paused', 'chat.resumed'];
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const CREATE_LOCK_KEY = '7348291650318473';

const COLS = `id, name, webhook_url, api_key_hash, phone_number, status, link_state,
              linked_at, settings, auto_status, batching, takeover, chat_history, self_commands, created_at, updated_at`;

// Messages from coded() are written for the caller and are safe to return.
function coded(code, message, status) {
  const e = new Error(message);
  e.code = code;
  if (status) { e.statusCode = status; e.expose = status < 500; }
  return e;
}

// ── Validation and normalisation ──────────────────────────────────────
function normalizeName(raw) { return String(raw || '').trim().toLowerCase(); }
function isValidName(name)  { return NAME_PATTERN.test(name); }

function defaultSettings() {
  return {
    events: EVENT_TYPES.filter(e => !NOISY_EVENTS.includes(e)),
    downloadMedia: true,
    maxMediaMb: setting.DEFAULT_MAX_MEDIA_MB,
    limitScale: 1,
    webhookRetryMinutes: 5,
    autoEventsSeen: true,
  };
}

// How long a failed webhook delivery may be retried, in minutes. 0 means no
// retries. Never above the fixed ceiling.
function clampRetryMinutes(n) {
  const v = Math.floor(Number(n));
  const max = C.WEBHOOK.retryCeilingMs / 60_000;
  if (!Number.isFinite(v)) return max;
  return Math.min(max, Math.max(0, v));
}

// Ban protection limits can only be LOWERED per connection: 1 keeps the
// built-in limits, 0.5 halves them. Anything above 1 is ignored.
function clampLimitScale(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 1;
  return Math.min(1, Math.max(0.1, v));
}

function clampMediaMb(n) {
  return Math.min(setting.HARD_MAX_MEDIA_MB, Math.max(1, Math.floor(n)));
}

// Lenient: used for values read back from the database. Unknown or malformed
// values fall back to the current/default value; the size is always clamped to
// the hard ceiling, so the stored setting can never exceed it.
function normalizeSettings(raw, base) {
  const start = base || defaultSettings();
  const out = {
    events: start.events.slice(), downloadMedia: start.downloadMedia,
    maxMediaMb: clampMediaMb(start.maxMediaMb || setting.DEFAULT_MAX_MEDIA_MB),
    limitScale: clampLimitScale(start.limitScale),
    webhookRetryMinutes: start.webhookRetryMinutes === undefined ? 5 : clampRetryMinutes(start.webhookRetryMinutes),
    autoEventsSeen: start.autoEventsSeen === true,
  };
  if (raw && typeof raw === 'object') {
    if (raw.autoEventsSeen === true) out.autoEventsSeen = true;
    if (Array.isArray(raw.events)) {
      out.events = EVENT_TYPES.filter(e => raw.events.includes(e) || (raw.autoEventsSeen !== true && NEW_EVENTS.includes(e)));
    }
    if (typeof raw.downloadMedia === 'boolean') out.downloadMedia = raw.downloadMedia;
    const mb = Number(raw.maxMediaMb);
    if (raw.maxMediaMb !== undefined && Number.isFinite(mb)) out.maxMediaMb = clampMediaMb(mb);
    if (raw.limitScale !== undefined) out.limitScale = clampLimitScale(raw.limitScale);
    if (raw.webhookRetryMinutes !== undefined) out.webhookRetryMinutes = clampRetryMinutes(raw.webhookRetryMinutes);
  }
  return out;
}

// Maximum accepted media size, in bytes, for a connection. Every size check
// (uploads, URL downloads, inbound media) reads from here.
function maxMediaBytes(connRow) {
  const mb = connRow && connRow.settings && connRow.settings.maxMediaMb;
  return clampMediaMb(Number.isFinite(mb) ? mb : setting.DEFAULT_MAX_MEDIA_MB) * 1024 * 1024;
}
function maxMediaBytesFor(connId) { return maxMediaBytes(peek(connId)); }

function mapRow(r) {
  return {
    id: r.id,
    name: r.name,
    webhookUrl: r.webhook_url || null,
    apiKeyHash: r.api_key_hash,
    phoneNumber: r.phone_number || null,
    status: r.status,
    linkState: r.link_state,
    linkedAt: r.linked_at || null,
    settings: normalizeSettings(r.settings),
    autoStatus: autoSettings.normalize(r.auto_status),
    batching: batchSettings.normalize(r.batching),
    takeover: takeoverSettings.normalize(r.takeover),
    chatHistory: historySettings.normalize(r.chat_history),
    selfCommands: selfcmdSettings.normalize(r.self_commands),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// What the dashboard may see. Never includes the key hash.
function publicView(row) {
  const { autoEventsSeen, ...settings } = row.settings;   // internal marker, not part of the response
  return {
    id: row.id,
    name: row.name,
    webhookUrl: row.webhookUrl,
    phoneNumber: row.phoneNumber,
    linkState: row.linkState,
    linkedAt: row.linkedAt,
    settings,
    createdAt: row.createdAt,
  };
}

// ── In-memory registry (no secrets) ───────────────────────────────────
const REGISTRY_TTL_MS     = 10_000;
const MISS_REFRESH_MIN_MS = 2_000;
const registry = { rows: [], loaded: false, at: 0, nextTry: 0, lastMissRefresh: 0, loading: null };

function unavailable() {
  return coded('DB_UNAVAILABLE', 'The database is not available yet.', 503);
}

function setRegistry(rows) {
  registry.rows = rows;
  registry.loaded = true;
  registry.at = Date.now();
}

function invalidateRegistry() { registry.at = 0; }

function refreshRegistry() {
  if (registry.loading) return registry.loading;
  registry.loading = db.query(`SELECT ${COLS} FROM gw_connections ORDER BY created_at ASC`)
    .then(res => { setRegistry(res.rows.map(mapRow)); })
    .finally(() => { registry.loading = null; });
  return registry.loading;
}

async function ensureFreshRegistry() {
  const now = Date.now();
  if (registry.loaded && (now - registry.at < REGISTRY_TTL_MS || now < registry.nextTry)) return;
  if (!registry.loaded && now < registry.nextTry) throw unavailable();
  try {
    await refreshRegistry();
    registry.nextTry = 0;
  } catch (err) {
    registry.nextTry = Date.now() + 5_000;
    if (!registry.loaded) throw unavailable();
    log.debug('Registry refresh failed; serving the last known data.', { message: err && err.message });
  }
}

function matchHash(hash) {
  let found = null;
  for (const row of registry.rows) {
    if (appCrypto.constantTimeEqualHex(row.apiKeyHash, hash)) found = row; // no early exit
  }
  return found;
}

async function refreshOnMiss() {
  const now = Date.now();
  if (now - registry.lastMissRefresh < MISS_REFRESH_MIN_MS) return;
  registry.lastMissRefresh = now;
  try { await refreshRegistry(); } catch { /* keep what we have */ }
}

async function resolveByApiKey(rawKey) {
  await ensureFreshRegistry();
  const hash = appCrypto.hashApiKey(rawKey);
  let hit = matchHash(hash);
  if (!hit) { await refreshOnMiss(); hit = matchHash(hash); }
  return hit;
}

async function resolveByName(rawName) {
  await ensureFreshRegistry();
  const name = normalizeName(rawName);
  let hit = registry.rows.find(r => r.name === name) || null;
  if (!hit) {
    await refreshOnMiss();
    hit = registry.rows.find(r => r.name === name) || null;
  }
  return hit;
}

// Synchronous, may be slightly stale. Used on hot paths (webhook filtering).
function peek(id) {
  return registry.rows.find(r => r.id === id) || null;
}

// ── Queries ───────────────────────────────────────────────────────────
async function listConnections() {
  const res = await db.query(`SELECT ${COLS} FROM gw_connections ORDER BY created_at ASC`);
  const rows = res.rows.map(mapRow);
  setRegistry(rows);
  return rows;
}

async function getConnection(id) {
  const res = await db.query(`SELECT ${COLS} FROM gw_connections WHERE id = $1`, [id]);
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

async function createConnection({ name, webhookUrl, settings }) {
  const id            = crypto.randomUUID();
  const apiKey        = appCrypto.generateApiKey();
  const signingSecret = appCrypto.generateSigningSecret();
  const secretEnc     = appCrypto.encrypt(signingSecret, `gw|webhook-secret|${id}`);
  const cfg           = normalizeSettings(settings && { ...settings, autoEventsSeen: true });

  let row;
  try {
    row = await db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [CREATE_LOCK_KEY]);
      const count = await client.query('SELECT count(*)::int AS n FROM gw_connections');
      if (count.rows[0].n >= setting.MAX_CONNECTIONS) {
        throw coded('MAX_CONNECTIONS', `The maximum of ${setting.MAX_CONNECTIONS} connections has been reached. Raise MAX_CONNECTIONS to add more.`, 409);
      }
      const ins = await client.query(
        `INSERT INTO gw_connections (id, name, webhook_url, webhook_secret_enc, api_key_hash, settings)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING ${COLS}`,
        [id, name, webhookUrl || null, secretEnc, appCrypto.hashApiKey(apiKey), JSON.stringify(cfg)],
      );
      return ins.rows[0];
    });
  } catch (err) {
    if (err && err.code === '23505') throw coded('NAME_TAKEN', `A connection named "${name}" already exists.`, 409);
    throw err;
  }
  invalidateRegistry();
  return { connection: mapRow(row), apiKey, signingSecret };
}

async function updateConnection(id, { webhookUrl, settings }) {
  const current = await getConnection(id);
  if (!current) return null;
  const nextUrl = webhookUrl === undefined ? current.webhookUrl : webhookUrl;
  const nextSettings = settings === undefined ? current.settings : normalizeSettings({ ...settings, autoEventsSeen: true }, current.settings);
  const res = await db.query(
    `UPDATE gw_connections SET webhook_url = $2, settings = $3::jsonb, updated_at = now()
     WHERE id = $1 RETURNING ${COLS}`,
    [id, nextUrl || null, JSON.stringify(nextSettings)],
  );
  invalidateRegistry();
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

async function rotateApiKey(id) {
  const apiKey = appCrypto.generateApiKey();
  const res = await db.query(
    `UPDATE gw_connections SET api_key_hash = $2, updated_at = now() WHERE id = $1 RETURNING id`,
    [id, appCrypto.hashApiKey(apiKey)],
  );
  if (!res.rows.length) return null;
  invalidateRegistry();
  return apiKey;
}

const secretCache = new Map(); // id -> { secret, at }
const SECRET_TTL_MS = 60_000;

// Hourly sweep (src/retention.js): cached decrypted secrets live one minute.
function sweepSecretCache(now = Date.now()) {
  let n = 0;
  for (const [id, e] of secretCache) if (now - e.at >= SECRET_TTL_MS) { secretCache.delete(id); n++; }
  return n;
}

async function rotateWebhookSecret(id) {
  const secret = appCrypto.generateSigningSecret();
  const res = await db.query(
    `UPDATE gw_connections SET webhook_secret_enc = $2, updated_at = now() WHERE id = $1 RETURNING id`,
    [id, appCrypto.encrypt(secret, `gw|webhook-secret|${id}`)],
  );
  secretCache.delete(id);
  return res.rows.length ? secret : null;
}

async function getWebhookSecret(id) {
  const hit = secretCache.get(id);
  if (hit && Date.now() - hit.at < SECRET_TTL_MS) return hit.secret;
  const res = await db.query('SELECT webhook_secret_enc FROM gw_connections WHERE id = $1', [id]);
  if (!res.rows.length) return null;
  const secret = appCrypto.decrypt(res.rows[0].webhook_secret_enc, `gw|webhook-secret|${id}`);
  secretCache.set(id, { secret, at: Date.now() });
  return secret;
}

async function deleteConnection(id) {
  const res = await db.query('DELETE FROM gw_connections WHERE id = $1 RETURNING id', [id]);
  secretCache.delete(id);
  invalidateRegistry();
  return res.rows.length > 0;
}

// fresh = a number that was just paired (not a reconnect of a linked one). A
// fresh link restarts the warm-up age, so a new number never inherits the
// ceiling limits of an older one. A reconnect keeps the original timestamp.
async function markLinked(id, phone, fresh) {
  await db.query(
    `UPDATE gw_connections
        SET link_state = 'linked', status = 'connected', phone_number = $2,
            linked_at = CASE WHEN $3::boolean THEN now() ELSE COALESCE(linked_at, now()) END,
            updated_at = now()
      WHERE id = $1`,
    [id, phone || null, !!fresh],
  );
  invalidateRegistry();
}

async function markUnlinked(id) {
  await db.query(
    `UPDATE gw_connections
        SET link_state = 'unlinked', status = 'logged_out', phone_number = NULL, updated_at = now()
      WHERE id = $1`,
    [id],
  );
  invalidateRegistry();
}

// Auto status settings live in their own column. The in-memory registry row is
// updated at once so the scheduler sees a change without waiting for a refresh.
async function updateAutoStatus(id, next) {
  const clean = autoSettings.normalize(next);
  const res = await db.query('UPDATE gw_connections SET auto_status = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(clean)]);
  if (!res.rows.length) return null;
  const r = registry.rows.find(x => x.id === id);
  if (r) r.autoStatus = clean;
  invalidateRegistry();
  return clean;
}

// Message batching settings live in their own column. The in-memory registry
// row is updated at once so a change applies to the very next message.
async function updateBatching(id, next) {
  const clean = batchSettings.normalize(next);
  const res = await db.query('UPDATE gw_connections SET batching = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(clean)]);
  if (!res.rows.length) return null;
  const r = registry.rows.find(x => x.id === id);
  if (r) r.batching = clean;
  invalidateRegistry();
  return clean;
}

// Human takeover settings (and the human-only list) live in their own column.
// The in-memory registry row is updated at once so a change applies to the very
// next message.
async function updateTakeover(id, next) {
  const clean = takeoverSettings.normalize(next);
  const res = await db.query('UPDATE gw_connections SET takeover = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(clean)]);
  if (!res.rows.length) return null;
  const r = registry.rows.find(x => x.id === id);
  if (r) r.takeover = clean;
  invalidateRegistry();
  return clean;
}

// Chat history settings (v1.5.3), same pattern.
async function updateChatHistory(id, next) {
  const clean = historySettings.normalize(next);
  const res = await db.query('UPDATE gw_connections SET chat_history = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(clean)]);
  if (!res.rows.length) return null;
  const r = registry.rows.find(x => x.id === id);
  if (r) r.chatHistory = clean;
  invalidateRegistry();
  return clean;
}

// Self-chat command settings (v1.5.4), same pattern.
async function updateSelfCommands(id, next) {
  const clean = selfcmdSettings.normalize(next);
  const res = await db.query('UPDATE gw_connections SET self_commands = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(clean)]);
  if (!res.rows.length) return null;
  const r = registry.rows.find(x => x.id === id);
  if (r) r.selfCommands = clean;
  invalidateRegistry();
  return clean;
}

async function setStatus(id, status) {
  await db.query('UPDATE gw_connections SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
}

module.exports = {
  EVENT_TYPES, NOISY_EVENTS,
  normalizeName, isValidName, normalizeSettings, defaultSettings, publicView,
  maxMediaBytes, maxMediaBytesFor,
  resolveByApiKey, resolveByName, peek, invalidateRegistry,
  listConnections, getConnection, createConnection, updateConnection,
  rotateApiKey, rotateWebhookSecret, getWebhookSecret, deleteConnection,
  markLinked, markUnlinked, setStatus, updateAutoStatus, updateBatching, updateTakeover, updateChatHistory, updateSelfCommands, sweepSecretCache,
};
