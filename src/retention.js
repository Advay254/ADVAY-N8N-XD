'use strict';

// The retention registry. Every item the gateway stores, in memory, in the
// database or on disk, is declared here with its maximum age. One sweep runs
// at startup and then every hour and enforces them.
//
// The owner's rule: nothing is kept longer than 25 hours except settings and
// configuration. The exceptions are declared honestly below, each with its
// reason, and listed by GET /settings/retention and in the dashboard Settings.
//
// A new stored item cannot slip through unnoticed:
//   - an item without a declared maximum age (or an exception with a reason) is
//     reported as an error in the log at startup;
//   - every gw_ table in the database must be declared either as swept or as
//     never swept; an undeclared table is reported as an error at startup.
//
// The sweep never deletes from a configuration table: it refuses, by an
// explicit list of tables and columns that are never swept.

const C   = require('./safety/constants');
const log = require('./log');

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = C.HOUR;
const MAX_AGE_MS = C.EVENT_RETENTION_MS;   // 25 hours

// ── Database tables ──────────────────────────────────────────────────────────────
// Swept: rows older than the cutoff are deleted. `column` is the timestamp.
const SWEPT_TABLES = Object.freeze([
  Object.freeze({ table: 'gw_auto_status',  column: 'posted_at', label: 'Automatic status schedule' }),
  Object.freeze({ table: 'gw_auto_actions', column: 'at',        label: 'Automatic status actions' }),
  // Human takeover pauses. created_at is when the row was last written; the row is
  // also deleted as soon as the pause has ended (src/takeover).
  Object.freeze({ table: 'gw_chat_pauses',  column: 'created_at', label: 'Human takeover pauses' }),
  // Chat history (v1.5.3). `at` is the time of the message, and a message older
  // than 25 hours is never stored, so this is also the age of the row. At most 12
  // rows per chat are kept besides (trimmed on every write).
  Object.freeze({ table: 'gw_chat_history', column: 'at',         label: 'Recent chat messages, text encrypted, at most 12 per chat' }),
  // View once (v1.6.1): the row is deleted by its own sweeper 24 hours after the message was SENT (together
  // with the encrypted file); this 25 hour rule on sent_at is the backstop for the row.
  Object.freeze({ table: 'gw_viewonce',     column: 'sent_at',    label: 'View once items kept by the owner, deleted 24 hours after they were sent (files encrypted)' }),
]);

// Never swept: configuration and operating state. The sweep refuses to delete
// from these, and refuses to use any of the listed columns as an age column.
const NEVER_SWEPT = Object.freeze({
  gw_connections:  Object.freeze({ why: 'Connection configuration: names, webhook addresses, settings, key hashes and encrypted signing secrets.',
    columns: Object.freeze(['id', 'name', 'webhook_url', 'webhook_secret_enc', 'api_key_hash', 'phone_number', 'status', 'link_state', 'linked_at', 'settings', 'auto_status', 'batching', 'takeover', 'chat_history', 'self_commands', 'created_at', 'updated_at']) }),
  gw_meta:         Object.freeze({ why: 'Global settings and the encryption key check.',
    columns: Object.freeze(['key', 'value', 'updated_at']) }),
  gw_auth_state:   Object.freeze({ why: 'The encrypted WhatsApp login of each connection. Deleting it would log the number out.',
    columns: Object.freeze(['connection_id', 'key', 'value', 'updated_at']) }),
  gw_leases:       Object.freeze({ why: 'One row per connection saying which running instance owns it. Replaced every few seconds and expires after 45 seconds by itself.',
    columns: Object.freeze(['connection_id', 'owner_id', 'expires_at', 'updated_at']) }),
  gw_safety_state: Object.freeze({ why: 'The saved safety engine state, one row per connection. The engine trims what is inside it by age (see the safety items); the list of known senders is a declared exception.',
    columns: Object.freeze(['connection_id', 'state', 'updated_at']) }),
  gw_s3_objects:   Object.freeze({ why: 'One row per file kept in the S3 bucket, with its expiry. The S3 sweeper deletes the file from the bucket and then the row when it expires (at most 30 days, the hard ceiling in src/s3/limits.js). Never deleted by age alone, so a file can never be left in the bucket without a row.',
    columns: Object.freeze(['key', 'purpose', 'size', 'created_at', 'expires_at']) }),
});

// ── Declarations ─────────────────────────────────────────────────────────────────
const items = [];

// declare({ id, label, where: 'memory' | 'database' | 'disk', maxAgeMs, prune?,
//           exception?, reason? })
// An exception has no maximum age and must say why. Anything else must have a
// maximum age of at most 25 hours. `prune(now)` returns how many entries it removed.
function declare(item) {
  const bad = (msg) => { log.error(`Retention: ${msg}`, { item: item && item.id }); };
  if (!item || typeof item.id !== 'string' || !item.id) return bad('an item was declared without an id.');
  if (items.some(i => i.id === item.id)) return bad(`"${item.id}" is declared twice.`);
  if (item.exception) {
    if (!item.reason) return bad(`"${item.id}" is an exception but gives no reason.`);
  } else if (!Number.isFinite(item.maxAgeMs) || item.maxAgeMs <= 0 || item.maxAgeMs > MAX_AGE_MS) {
    return bad(`"${item.id}" has no valid maximum age (it must be above 0 and at most 25 hours, or be a declared exception).`);
  }
  items.push(Object.freeze({ exception: false, reason: null, prune: null, ...item }));
}

const lazy = (modulePath, fn) => (now) => { const m = require(modulePath); return fn(m, now); };

let declared = false;
function declareAll() {
  if (declared) return;
  declared = true;
  // Webhook delivery
  declare({ id: 'webhook.queue', label: 'Failed webhook deliveries waiting for a retry', where: 'memory', maxAgeMs: C.WEBHOOK.retryCeilingMs,
    prune: lazy('./webhook', (m, now) => m.sweep(now)) });
  declare({ id: 'webhook.log', label: 'Webhook delivery log (last 50 attempts per connection, no message content)', where: 'memory', maxAgeMs: MAX_AGE_MS });

  // Duplicate send protection
  declare({ id: 'idempotency.keys', label: 'Idempotency keys of send requests', where: 'memory', maxAgeMs: C.RETENTION.idempotencyMs,
    prune: lazy('./idempotency', (m, now) => m.sweep(now)) });

  // Received data
  declare({ id: 'store.messages', label: 'Recent messages (for replies and lookups)', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./store', (m, now) => m.pruneOld(now)) });
  declare({ id: 'store.statuses', label: 'Received statuses', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'store.activity', label: 'Recent activity list', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'handler.seen', label: 'Ids of messages already handled (to ignore repeats)', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./handler', (m, now) => m.pruneSeen(now)) });
  declare({ id: 'media.files', label: 'Downloaded inbound media files and their links', where: 'disk', maxAgeMs: C.MEDIA_KEEP_MS,
    prune: lazy('./media', (m) => { m.cleanupOldMedia().catch(() => {}); return 0; }) });
  declare({ id: 'store.address_book', label: 'Contacts, chats and phone number pairs', where: 'memory', exception: true,
    reason: 'Address book data, not events. Kept in memory only, never written to the database, limited by count (5000 contacts, 2000 chats, 5000 pairs per connection) and rebuilt from WhatsApp after a restart.' });

  // Safety engine
  declare({ id: 'safety.usage', label: 'Send counters for the daily and hourly limits', where: 'memory', maxAgeMs: C.DAY,
    prune: lazy('./safety', (m, now) => m.pruneAll(now)) });
  declare({ id: 'safety.cold_outreach', label: 'Numbers contacted cold, and whether they replied', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.group_seen', label: 'Numbers seen only through a shared group', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.replies', label: 'Times people replied to cold outreach', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.outcomes', label: 'Recent send results used for the health rating', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.disconnects', label: 'Times the connection dropped', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.number_cache', label: 'Numbers already confirmed on WhatsApp', where: 'memory', maxAgeMs: C.EXISTS_CACHE_MS });
  declare({ id: 'safety.duplicates', label: 'Fingerprints used to refuse the same message twice in a minute', where: 'memory', maxAgeMs: C.DUPLICATE_WINDOW_MS });
  declare({ id: 'safety.bulk', label: 'Fingerprints used to stop identical text to many new numbers', where: 'memory', maxAgeMs: C.BULK_WINDOW_MS });
  declare({ id: 'safety.jobs', label: 'Finished send summaries (for the queue id lookup)', where: 'memory', maxAgeMs: MAX_AGE_MS });
  declare({ id: 'safety.queue', label: 'Sends waiting in the queue', where: 'memory', maxAgeMs: C.QUEUE_ITEM_TTL_MS });
  declare({ id: 'safety.known_senders', label: 'Known senders (numbers that messaged this connection or already had a chat)', where: 'database', exception: true,
    reason: 'Saved in gw_safety_state so people who wrote to this number are not treated as strangers after a restart. Up to 5000 numbers per connection and no message time older than 25 hours is kept: older times are replaced by a plain "known" mark.' });
  declare({ id: 'safety.state', label: 'Saved safety state (counters, pause)', where: 'database', maxAgeMs: MAX_AGE_MS });

  // Automatic status
  declare({ id: 'autostatus.memory', label: 'Automatic status schedule and actions in memory', where: 'memory', maxAgeMs: MAX_AGE_MS });
  for (const t of SWEPT_TABLES) {
    declare({ id: `db.${t.table}`, label: `${t.label} (table ${t.table})`, where: 'database', maxAgeMs: MAX_AGE_MS });
  }

  // Message batching (v1.5.1): memory only, never written anywhere. A batch is
  // delivered at the latest after the hold ceiling (30 seconds).
  declare({ id: 'batching.pending', label: 'Text messages held for batching before they are delivered (memory only, at most 30 seconds)', where: 'memory', maxAgeMs: C.BATCHING.holdMaxMs,
    prune: lazy('./batching', (m, now) => m.sweep(now)) });

  // Human takeover (v1.5.2)
  declare({ id: 'takeover.pauses', label: 'Chats paused for the human, in memory (each ends by itself, 24 hours at most; also saved in gw_chat_pauses)', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./takeover', (m, now) => m.sweep(now)) });
  declare({ id: 'takeover.own_ids', label: 'Ids of messages this gateway sent itself (to tell them from messages a person sent)', where: 'memory', maxAgeMs: MAX_AGE_MS });

  // Chat history (v1.5.3): the rows are covered by the swept table above. The
  // write queue is memory only and holds a message for about a second.
  declare({ id: 'history.queue', label: 'Chat history writes waiting to be saved (memory only, flushed within about a second, dropped if the database is unavailable)', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./history', (m, now) => m.sweep(now)) });

  // Self-chat commands (v1.5.4): memory only. Nothing about commands is stored in the database.
  declare({ id: 'selfcmd.memory', label: 'Self-chat commands: ids already handled, command times and the numbered lists of the last reply (memory only)', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./selfcmd', (m, now) => m.sweep(now)) });

  // Sent messages kept for retry requests, and the retry counters (v1.5.5)
  declare({ id: 'resend.memory', label: 'Messages the gateway sent (kept so a retry request can be answered) and the retry counters', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./resend', (m, now) => m.sweep(now)) });

  // Short caches and counters
  declare({ id: 'cache.groups', label: 'Cached group list', where: 'memory', maxAgeMs: C.GROUPS_CACHE_MS,
    prune: lazy('./routes/groups', (m, now) => m.sweep(now)) });
  declare({ id: 'cache.read_receipts', label: 'Cached read receipts privacy setting', where: 'memory', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./routes/status', (m, now) => m.sweep(now)) });
  declare({ id: 'cache.devices', label: 'Device list cache of the WhatsApp library', where: 'memory', maxAgeMs: HOUR,
    prune: lazy('./connection', (m) => m.sweepDeviceCaches()) });
  declare({ id: 'cache.secrets', label: 'Decrypted webhook signing secrets', where: 'memory', maxAgeMs: MIN,
    prune: lazy('./db/connections', (m, now) => m.sweepSecretCache(now)) });
  declare({ id: 'counters.api_rate', label: 'API request counters (rate limit)', where: 'memory', maxAgeMs: MIN,
    prune: lazy('./rateLimiter', (m, now) => m.sweep(now)) });
  declare({ id: 'counters.key_failures', label: 'Failed API key counters', where: 'memory', maxAgeMs: 5 * MIN,
    prune: lazy('./middleware', (m, now) => m.sweepFailures(now)) });
  declare({ id: 'counters.login', label: 'Failed dashboard login counters and signed-out session ids', where: 'memory', maxAgeMs: 15 * MIN,
    prune: lazy('./adminAuth', (m, now) => m.sweep(now)) });

  // S3 storage (v1.6.0), only when the owner switches it on in Settings.
  declare({ id: 's3.objects', label: 'Media files kept in the owner\'s S3 bucket', where: 'database', exception: true,
    reason: 'Only when S3 storage is switched on in Settings. Each file is deleted from the bucket when its expiry passes, after the number of days chosen in Settings (never more than 30, the hard ceiling), and the total size stays under the chosen limit. The bucket belongs to the owner. The gateway keeps only a row per file (gw_s3_objects).',
    prune: lazy('./objectMedia', (m) => m.sweep()) });

  // View once (v1.6.1): files on the disk or in S3 are encrypted and removed 24 hours after sending.
  declare({ id: 'viewonce.files', label: 'View once files (encrypted, on the disk or in the owner\'s S3 bucket), deleted 24 hours after they were sent', where: 'disk', maxAgeMs: MAX_AGE_MS,
    prune: lazy('./viewonce', (m) => m.sweep()) });

  // Configuration
  declare({ id: 'config.connections', label: 'Connection configuration and settings', where: 'database', exception: true,
    reason: 'Settings and configuration are exempt from the 25 hour rule. This covers gw_connections, gw_meta, gw_auth_state (the encrypted WhatsApp login) and gw_leases (one short-lived row per connection).' });
  declare({ id: 'config.log_secrets', label: 'Secrets registered for hiding in logs', where: 'memory', exception: true,
    reason: 'Needed to keep secrets out of the logs while the process runs. Never written anywhere.' });
}

// ── Sweep ───────────────────────────────────────────────────────────────────
function assertSweepable(table, column) {
  if (Object.prototype.hasOwnProperty.call(NEVER_SWEPT, table)) {
    throw new Error(`Retention: refusing to delete from configuration table ${table}.`);
  }
  for (const cfg of Object.values(NEVER_SWEPT)) {
    if (cfg.columns.includes(column) && !SWEPT_TABLES.some(t => t.table === table && t.column === column)) {
      throw new Error(`Retention: refusing to use configuration column ${column}.`);
    }
  }
  if (!SWEPT_TABLES.some(t => t.table === table && t.column === column)) {
    throw new Error(`Retention: ${table}.${column} is not a declared swept table.`);
  }
}

// Deletes rows older than the cutoff from one declared table. Returns the count.
async function sweepTable(db, table, column, cutoffMs) {
  assertSweepable(table, column);
  const res = await db.query(`DELETE FROM ${table} WHERE ${column} < $1`, [new Date(cutoffMs).toISOString()]);
  return res.rowCount || 0;
}

let last = null;
let running = false;

async function runSweep(now = Date.now(), dbPool) {
  declareAll();
  if (running) return last;
  running = true;
  const removed = {};
  const errors = [];
  try {
    for (const it of items) {
      if (!it.prune) continue;
      try { removed[it.id] = Number(await it.prune(now)) || 0; }
      catch (err) { errors.push(it.id); log.warn('Retention sweep step failed.', { item: it.id, message: err && err.message }); }
    }
    const db = dbPool || require('./db/pool');
    if (db.isReady()) {
      for (const t of SWEPT_TABLES) {
        try { removed[`db.${t.table}`] = await sweepTable(db, t.table, t.column, now - MAX_AGE_MS); }
        catch (err) { errors.push(`db.${t.table}`); log.warn('Retention sweep step failed.', { item: `db.${t.table}`, message: err && err.message }); }
      }
    }
    last = { at: now, removedTotal: Object.values(removed).reduce((a, b) => a + b, 0), errors };
    return last;
  } finally { running = false; }
}

// Every gw_ table must be declared. An undeclared table is an error in the log.
async function checkTables(dbPool) {
  const db = dbPool || require('./db/pool');
  try {
    const res = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'gw\\_%'`);
    const known = new Set([...SWEPT_TABLES.map(t => t.table), ...Object.keys(NEVER_SWEPT)]);
    const missing = res.rows.map(r => r.table_name).filter(n => !known.has(n));
    for (const n of missing) log.error(`Retention: the table ${n} has no declared retention. Declare it in src/retention.js as swept or as never swept.`, { table: n });
    return missing;
  } catch (err) {
    log.debug('Retention table check skipped.', { message: err && err.message });
    return [];
  }
}

// ── Inventory (read-only) ─────────────────────────────────────────
const label = (ms) => {
  if (ms === null) return 'Not limited by age (declared exception)';
  if (ms % HOUR === 0) { const h = ms / HOUR; return `${h} hour${h === 1 ? '' : 's'}`; }
  if (ms % MIN === 0) { const m = ms / MIN; return `${m} minute${m === 1 ? '' : 's'}`; }
  return `${Math.round(ms / SEC)} seconds`;
};

function inventory() {
  declareAll();
  return {
    rule: 'Nothing is kept longer than 25 hours, in memory or in the database, except settings and configuration and the declared exceptions below.',
    maxAgeHours: MAX_AGE_MS / HOUR,
    sweep: { everyMinutes: C.RETENTION.sweepEveryMs / MIN, lastRunAt: last ? new Date(last.at).toISOString() : null, lastRemoved: last ? last.removedTotal : null },
    items: items.map(i => ({
      id: i.id, label: i.label, where: i.where,
      maxAgeSeconds: i.exception ? null : Math.round(i.maxAgeMs / SEC),
      maxAge: label(i.exception ? null : i.maxAgeMs),
      exception: !!i.exception, reason: i.exception ? i.reason : null,
    })),
    neverSwept: Object.entries(NEVER_SWEPT).map(([table, v]) => ({ table, why: v.why })),
  };
}

// ── Lifecycle ───────────────────────────────────────────────────────────────
let timer = null;
let started = false;

function start() {
  if (started) return;
  started = true;
  declareAll();
  const run = () => { runSweep().catch(err => log.warn('Retention sweep failed.', { message: err && err.message })); };
  run();
  timer = setInterval(run, C.RETENTION.sweepEveryMs);
  if (timer.unref) timer.unref();
  const db = require('./db/pool');
  db.events.on('ready', () => { checkTables(); run(); });
  if (db.isReady()) checkTables();
}

function stop() { if (timer) { clearInterval(timer); timer = null; } started = false; }

// For tests: declarations without timers.
function _reset() { items.length = 0; last = null; declared = false; }

module.exports = { start, stop, declare, declareAll, runSweep, sweepTable, checkTables, inventory, items, SWEPT_TABLES, NEVER_SWEPT, MAX_AGE_MS, _reset };
