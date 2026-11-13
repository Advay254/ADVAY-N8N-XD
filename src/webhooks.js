'use strict';

// Extra webhooks (v1.6.3). A connection can send its events to up to 3 addresses.
//
//   Webhook 1     the connection's own address and event list (gw_connections.webhook_url and
//                 settings.events). Nothing about it changed, so every existing setup keeps working.
//   Webhooks 2, 3 kept here: { id, url, events }. One row per connection in gw_meta
//                 ('webhooks_extra:<connection id>'), each with its OWN list of event types.
//
// All webhooks of a connection share the connection's signing secret, media setting and retry window.
// Each address has its own delivery queue and circuit breaker (src/webhook.js), so a slow or dead
// receiver never holds up the others.

const crypto = require('crypto');
const db     = require('./db/pool');
const log    = require('./log');

const MAX_TOTAL = 3;                    // webhooks per connection, the first one included
const MAX_EXTRA = MAX_TOTAL - 1;
const PREFIX = 'webhooks_extra:';
const ID = /^[a-f0-9]{8}$/;
const REFRESH_MS = 10_000;              // other instances can change it, so the cache is re-read often

let types = null;
const eventTypes = () => types || (types = require('./db/connections').EVENT_TYPES);

// Lenient: used for values read back from the database and for values already validated by the route.
// Keeps at most MAX_EXTRA entries, drops entries without an address, keeps only known event types and
// gives every entry a unique id.
function clean(list) {
  const out = [];
  const seen = new Set();
  for (const h of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_EXTRA) break;
    if (!h || typeof h !== 'object' || typeof h.url !== 'string' || !h.url.trim()) continue;
    let id = typeof h.id === 'string' && ID.test(h.id) && !seen.has(h.id) ? h.id : null;
    while (!id || seen.has(id)) id = crypto.randomBytes(4).toString('hex');
    seen.add(id);
    const ev = Array.isArray(h.events) ? h.events : [];
    out.push({ id, url: h.url.trim().slice(0, 2048), events: eventTypes().filter((e) => ev.includes(e)) });
  }
  return out;
}

const cache = new Map();                // connection id -> [{ id, url, events }]
let writes = 0;                         // counts changes made here, so a read that started earlier never overwrites them

const list = (connId) => cache.get(connId) || [];

async function load() {
  if (!db.isReady()) return;
  const before = writes;
  try {
    const r = await db.query('SELECT key, value FROM gw_meta WHERE left(key, $2::int) = $1', [PREFIX, PREFIX.length]);
    if (writes !== before) return;      // something changed while reading; the next refresh picks it up
    const next = new Map();
    for (const row of r.rows) {
      try {
        const hooks = clean(JSON.parse(row.value));
        if (hooks.length) next.set(row.key.slice(PREFIX.length), hooks);
      } catch { /* a bad row is skipped */ }
    }
    cache.clear();
    for (const [k, v] of next) cache.set(k, v);
  } catch (err) { log.debug('Extra webhooks could not be read.', { message: err && err.message }); }
}

// Replaces the extra webhooks of one connection. Returns what was stored.
async function set(connId, hooks) {
  const next = clean(hooks);
  if (next.length) {
    await db.query(
      `INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [PREFIX + connId, JSON.stringify(next)]);
  } else {
    await db.query('DELETE FROM gw_meta WHERE key = $1', [PREFIX + connId]);
  }
  writes += 1;
  if (next.length) cache.set(connId, next); else cache.delete(connId);
  return next;
}

async function remove(connId) {
  await db.query('DELETE FROM gw_meta WHERE key = $1', [PREFIX + connId]);
  writes += 1;
  cache.delete(connId);
}

let timer = null;
function start() {
  if (timer) return;
  load();
  db.events.on('ready', () => { load(); });
  timer = setInterval(load, REFRESH_MS);
  if (timer.unref) timer.unref();
}

module.exports = { MAX_TOTAL, MAX_EXTRA, ID, list, set, remove, start, load, clean };
