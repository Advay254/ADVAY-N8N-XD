'use strict';

// Webhook delivery, one small queue per destination.
//
// - Destination, signing secret and the list of forwarded event types all
//   belong to the connection. Nothing is read from environment variables.
// - Up to 3 destinations per connection (v1.6.3). The first is the connection's own
//   webhook URL with settings.events. Two more can be added (src/webhooks.js), each
//   with its own URL and its own list of event types. All of them are signed with the
//   connection's signing secret and follow its retry window. Each destination has its
//   own queue and circuit breaker, so a dead receiver never holds up the others.
// - Every request body is signed with HMAC SHA-256 using the connection's own
//   signing secret. The signature covers "<timestamp>.<body>" and is sent in
//   X-ADVIX-Signature next to X-ADVIX-Timestamp (unix seconds) so a receiver
//   can reject old or replayed requests. No API key is ever sent.
// - The destination is checked against server-side request forgery again at
//   the moment of delivery (private, loopback, link-local and metadata
//   addresses are refused) and the connection goes to the address that was
//   checked. Redirects are not followed.
// - Every payload carries connectionId and connectionName.
//
// Reliability (per destination):
//   - enqueue() never waits. WhatsApp event handling is never held up by a
//     slow or dead receiver.
//   - Several deliveries run at once, so one slow request does not stall the
//     ones behind it. Events can therefore arrive slightly out of order; every
//     payload carries a timestamp.
//   - Delivery rules (v1.5.0). Any 2xx ends an event. 404 and 410 ("receiver
//     not active") and other 4xx answers except 408 and 429 drop the event at
//     once, with no retry and no copy. 408, 429, 5xx, timeouts and network
//     errors are retried after about 5 s, 20 s, 60 s and then every 2 minutes,
//     but only while the event is younger than the connection's retry window
//     (webhookRetryMinutes, 0 to 5, default 5; the ceiling of 5 minutes is a
//     constant). At that age the event is deleted and never delivered later,
//     also while the circuit breaker is open. Nothing about a failed delivery
//     is written anywhere; a restart drops whatever was waiting.
//   - When a receiver recovers, the waiting events are delivered oldest first,
//     one at a time, 1 to 3 seconds apart, and carry "delayed": true and
//     "ageSeconds" next to the timestamp. Events delivered at the first try
//     do not carry them.
//   - The queue is bounded; the oldest events are dropped when it is full.
//   - A circuit breaker opens after repeated failures: while it is open the
//     receiver is not contacted at all, then a single probe request decides
//     whether to resume. The wait grows each time the probe fails.
//   - A bounded in-memory log of the last 50 attempts per connection (no
//     bodies, headers or secrets) is kept for 25 hours at most. Entries of
//     extra webhooks carry "webhook": "<id>".
//   - System events (send.completed, send.failed, connection.paused,
//     connection.resumed) are always delivered to every destination of a
//     connection, whatever its event filter says.

const crypto    = require('crypto');
const setting   = require('../setting');
const log       = require('./log');
const appCrypto = require('./crypto');
const connectionsDb = require('./db/connections');
const extra     = require('./webhooks');
const { safeRequest } = require('./safeFetch');

const C = require('./safety/constants');

const CONCURRENCY          = 4;
const BREAKER_THRESHOLD    = 5;          // consecutive failed attempts
const BREAKER_BASE_MS      = 30_000;
const BREAKER_MAX_MS       = 10 * 60_000;
const W = C.WEBHOOK;

extra.start();            // loads the extra webhooks and keeps them fresh; safe to call more than once

const SYSTEM_EVENTS = ['send.completed', 'send.failed', 'connection.paused', 'connection.resumed'];

const queues = new Map(); // queue key -> queue ("<connectionId>" for the first webhook, "<connectionId>#<hookId>" for extras)
const logs   = new Map(); // connectionId -> [entry], newest first
let stopping = false;

const keyOf = (connectionId, hookId) => (hookId ? `${connectionId}#${hookId}` : connectionId);

function getQueue(connectionId, hookId) {
  const key = keyOf(connectionId, hookId);
  let q = queues.get(key);
  if (!q) {
    q = { key, connectionId, hookId: hookId || null, items: [], inflight: 0, timer: null, droppedAt: 0, gapUntil: 0,
          breaker: { fails: 0, openUntil: 0, step: 0, probing: false, loggedAt: 0 } };
    queues.set(key, q);
  }
  return q;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function jittered(ms) { return Math.round(ms * (0.7 + Math.random() * 0.6)); }
function between(a, b) { return a + Math.random() * (b - a); }

// ── Delivery log (memory only, never bodies, headers or secrets) ──────
function record(connectionId, entry) {
  let l = logs.get(connectionId);
  if (!l) { l = []; logs.set(connectionId, l); }
  l.unshift({ at: Date.now(), ...entry });
  if (l.length > W.logMax) l.length = W.logMax;
}
function pruneLogs(now = Date.now()) {
  let removed = 0;
  for (const [id, l] of logs) {
    const keep = l.filter(e => now - e.at < C.EVENT_RETENTION_MS);
    removed += l.length - keep.length;
    if (keep.length) logs.set(id, keep); else logs.delete(id);
  }
  return removed;
}
function deliveries(connectionId, limit) {
  pruneLogs();
  return (logs.get(connectionId) || []).slice(0, Math.max(1, Math.min(limit || W.logMax, W.logMax)));
}

// How long an event may stay in the queue, from the connection's own setting.
// With a window of 0 there are no retries; an event only gets a short grace to
// wait for a free slot for its first attempt.
function retryWindowMs(row) {
  const m = Number(row && row.settings && row.settings.webhookRetryMinutes);
  const minutes = Number.isFinite(m) ? Math.max(0, Math.min(W.retryCeilingMs / 60_000, m)) : W.retryCeilingMs / 60_000;
  return Math.min(W.retryCeilingMs, minutes * 60_000);
}
function lifetimeMs(row) { const w = retryWindowMs(row); return w > 0 ? w : W.firstTryGraceMs; }

// The destinations of a connection: the first one (hookId null) and up to two extras.
// Each is { hookId, url, events }.
function destinations(row) {
  const out = [];
  if (!row) return out;
  if (row.webhookUrl) out.push({ hookId: null, url: row.webhookUrl, events: (row.settings && row.settings.events) || [] });
  for (const h of extra.list(row.id)) out.push({ hookId: h.id, url: h.url, events: h.events });
  return out;
}
const wants = (dest, event) => SYSTEM_EVENTS.includes(event) || dest.events.includes(event);

// True when this connection has at least one destination that wants this event type.
// Callers use it to skip expensive work (such as media downloads) early.
function isEventEnabled(connectionId, event) {
  const row = connectionsDb.peek(connectionId);
  return destinations(row).some(d => wants(d, event));
}

// Events that are about one chat. While a chat is paused for the human (human
// takeover), or its number is on the human-only list, none of them is delivered:
// not queued, not held and not replayed later, whatever the event toggles say.
const CHAT_EVENTS = new Set(['message.received', 'message.status', 'message.reaction', 'message.deleted', 'message.edited', 'presence.update', 'call.received']);

function enqueue(connectionId, event, data) {
  if (stopping) return;
  const row = connectionsDb.peek(connectionId);
  const targets = destinations(row).filter(d => wants(d, event));
  if (!targets.length) return;
  if (CHAT_EVENTS.has(event) && data) {
    const chat = data.chatId || data.from;
    try { if (chat && require('./takeover').isSilenced(connectionId, chat)) return; } catch { /* takeover never blocks delivery by failing */ }
  }
  const at = Date.now();
  for (const d of targets) {
    const q = getQueue(connectionId, d.hookId);
    const tag = d.hookId ? { webhook: d.hookId } : {};
    if (q.items.length >= setting.WEBHOOK_QUEUE_MAX) {
      const old = q.items.shift();
      record(connectionId, { ...tag, event: old.event, deliveryId: old.deliveryId, outcome: 'dropped', attempt: old.attempts, reason: 'queue full' });
      if (Date.now() - q.droppedAt > 60_000) {
        q.droppedAt = Date.now();
        log.warn('Webhook queue is full; dropping the oldest events. The receiver is too slow or unreachable.', { connectionId, webhook: d.hookId || undefined });
      }
    }
    q.items.push({ event, data, at, deliveryId: crypto.randomUUID(), attempts: 0, readyAt: 0, delayed: q.breaker.openUntil > Date.now() });
    pump(q);
  }
}

function expire(q, row, now) {
  const life = lifetimeMs(row);
  const tag = q.hookId ? { webhook: q.hookId } : {};
  for (let i = q.items.length - 1; i >= 0; i--) {
    const it = q.items[i];
    if (now - it.at >= life) {
      q.items.splice(i, 1);
      record(q.connectionId, { ...tag, event: it.event, deliveryId: it.deliveryId, outcome: 'expired', attempt: it.attempts, reason: 'older than the retry window, deleted' });
    }
  }
  return life;
}

// Starts as many deliveries as the rules allow and arms a timer for the next
// moment something changes (an item becomes ready, the gap ends, the breaker
// closes or the oldest event reaches the end of its window). Never throws,
// never awaits.
function pump(q) {
  if (q.timer) { clearTimeout(q.timer); q.timer = null; }
  const row = connectionsDb.peek(q.connectionId);
  const now = Date.now();
  const life = expire(q, row, now);
  const b = q.breaker;
  let nextWake = Infinity;

  if (b.openUntil > now) {
    q.items.forEach(i => { i.delayed = true; });
    nextWake = b.openUntil;           // circuit open: nothing is sent until then
  } else {
    const halfOpen = b.fails >= BREAKER_THRESHOLD;   // one probe at a time
    const serial = halfOpen || q.items.some(i => i.delayed);   // delayed events are replayed one by one
    if (serial) {
      q.items.sort((x, y) => x.at - y.at);
      if (q.inflight === 0) {
        if (q.gapUntil > now) nextWake = Math.min(nextWake, q.gapUntil);
        else {
          const i = q.items.findIndex(it => it.readyAt <= now);
          if (i >= 0) {
            const [item] = q.items.splice(i, 1);
            q.inflight += 1;
            attempt(q, item).catch(err => log.error('Webhook worker crashed', { message: err && err.message }));
          }
        }
      }
    } else {
      for (let i = 0; i < q.items.length && q.inflight < CONCURRENCY; ) {
        const item = q.items[i];
        if (item.readyAt > now) { i++; continue; }
        q.items.splice(i, 1);
        q.inflight += 1;
        attempt(q, item).catch(err => log.error('Webhook worker crashed', { message: err && err.message }));
      }
    }
    for (const item of q.items) if (item.readyAt > now) nextWake = Math.min(nextWake, item.readyAt);
  }
  // Every waiting event is deleted at the end of its window, wherever it waits.
  for (const item of q.items) nextWake = Math.min(nextWake, item.at + life);

  if (nextWake !== Infinity && !stopping) {
    q.timer = setTimeout(() => { q.timer = null; pump(q); }, Math.max(20, nextWake - Date.now()));
    if (q.timer.unref) q.timer.unref();
  }
}

function openBreaker(q, row) {
  const b = q.breaker;
  const wait = Math.min(BREAKER_BASE_MS * Math.pow(2, b.step), BREAKER_MAX_MS);
  b.step += 1;
  b.openUntil = Date.now() + jittered(wait);
  if (Date.now() - b.loggedAt > 60_000) {
    b.loggedAt = Date.now();
    log.warn('Webhook receiver keeps failing; pausing deliveries for a while.', {
      connection: row && row.name, webhook: q.hookId || undefined, retryInSeconds: Math.round((b.openUntil - Date.now()) / 1000),
    });
  }
}

// What a receiver's answer means: 'ok', 'inactive' (404 and 410), 'rejected'
// (other 4xx except 408 and 429) or 'temporary' (408, 429, 5xx, anything else).
function classify(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404 || status === 410) return 'inactive';
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'rejected';
  return 'temporary';
}

// The current address of one destination, or null when it was removed while the event waited.
function urlOf(row, hookId) {
  if (!row) return null;
  if (!hookId) return row.webhookUrl || null;
  const h = extra.list(row.id).find(x => x.id === hookId);
  return h ? h.url : null;
}

async function attempt(q, item) {
  const connectionId = q.connectionId;
  const row = connectionsDb.peek(connectionId);
  const tag = q.hookId ? { webhook: q.hookId } : {};
  const startedAsDelayed = item.delayed || item.attempts > 0;
  try {
    const url = urlOf(row, q.hookId);
    if (!url) return;                                     // webhook removed while queued: nothing to do
    const secret = await connectionsDb.getWebhookSecret(connectionId);
    if (!secret) return;                                  // connection deleted

    const now = Date.now();
    const payload = { event: item.event, connectionId: row.id, connectionName: row.name, timestamp: item.at };
    if (startedAsDelayed) { payload.delayed = true; payload.ageSeconds = Math.max(0, Math.round((now - item.at) / 1000)); }
    payload.data = item.data;
    const body = JSON.stringify(payload);
    const ts = Math.floor(now / 1000);
    const res = await safeRequest({
      url,
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'webhook-delivery/1',
        'X-ADVIX-Event': item.event,
        'X-ADVIX-Delivery': item.deliveryId,
        'X-ADVIX-Timestamp': String(ts),
        'X-ADVIX-Signature': `sha256=${appCrypto.signWebhook(secret, ts, body)}`,
      },
      timeoutMs: setting.WEBHOOK_TIMEOUT_MS,
      maxBytes: 64 * 1024,
      maxRedirects: 0,
    });
    item.attempts += 1;
    const kind = classify(res.status);
    if (kind === 'ok') {
      q.breaker.fails = 0;
      q.breaker.step = 0;
      record(connectionId, { ...tag, event: item.event, deliveryId: item.deliveryId, outcome: 'delivered', status: res.status, attempt: item.attempts });
      return;
    }
    if (kind === 'inactive') {
      record(connectionId, { ...tag, event: item.event, deliveryId: item.deliveryId, outcome: 'dropped', status: res.status, attempt: item.attempts, reason: 'receiver not active' });
      return;
    }
    if (kind === 'rejected') {
      log.warn('Webhook receiver rejected an event; it will not be retried', { connection: row.name, webhook: q.hookId || undefined, event: item.event, status: res.status });
      record(connectionId, { ...tag, event: item.event, deliveryId: item.deliveryId, outcome: 'dropped', status: res.status, attempt: item.attempts, reason: `rejected with status ${res.status}` });
      return;
    }
    const err = new Error(`Receiver answered with status ${res.status}.`);
    err.status = res.status;
    throw err;
  } catch (err) {
    if (err && err.name === 'UrlSafetyError') {
      log.warn('Webhook destination refused', { connection: row && row.name, webhook: q.hookId || undefined, event: item.event, message: err.message });
      record(connectionId, { ...tag, event: item.event, deliveryId: item.deliveryId, outcome: 'dropped', attempt: item.attempts, reason: 'destination refused' });
    } else {
      if (!(err && err.status)) item.attempts += 1;        // a status answer was already counted
      q.breaker.fails += 1;
      if (q.breaker.fails >= BREAKER_THRESHOLD) openBreaker(q, row);
      const max = Math.max(1, setting.WEBHOOK_RETRIES);   // the global setting is the most attempts; the window can only make it fewer
      const window = retryWindowMs(row);
      const errClass = (err && err.status) ? undefined : ((err && (err.code || err.name)) || 'error');
      const base = { ...tag, event: item.event, deliveryId: item.deliveryId, status: (err && err.status) || undefined, error: errClass, attempt: item.attempts };
      const delay = W.retryDelaysMs[Math.min(item.attempts - 1, W.retryDelaysMs.length - 1)];
      const readyAt = Date.now() + jittered(delay);
      if (stopping) {
        record(connectionId, { ...base, outcome: 'dropped', reason: 'shutting down' });
      } else if (window <= 0) {
        record(connectionId, { ...base, outcome: 'dropped', reason: 'retries are off for this connection' });
      } else if (item.attempts >= max) {
        record(connectionId, { ...base, outcome: 'dropped', reason: 'attempt limit reached' });
      } else if (readyAt - item.at >= window) {
        record(connectionId, { ...base, outcome: 'expired', reason: 'next retry would be past the retry window, deleted' });
      } else {
        item.delayed = true;
        item.readyAt = readyAt;
        q.items.push(item);                               // retried later, others keep flowing
        record(connectionId, { ...base, outcome: 'will retry' });
      }
      log.warn('Webhook delivery failed', {
        connection: row && row.name, webhook: q.hookId || undefined, event: item.event, attempts: item.attempts,
        status: (err && err.status) || undefined, code: (err && err.code) || undefined, message: err && err.message,
      });
    }
  } finally {
    q.inflight -= 1;
    if (startedAsDelayed) q.gapUntil = Date.now() + Math.round(between(W.replayGapMs[0], W.replayGapMs[1]));
    if (queues.get(q.key) === q) pump(q);
  }
}

// One signed test delivery, sent right now and never retried or queued. Used by
// the dashboard's Test webhook button. hookId is null for the first webhook.
// Returns a plain result, never throws.
async function sendTest(connectionId, hookId) {
  const row = connectionsDb.peek(connectionId);
  const url = urlOf(row, hookId || null);
  if (!url) return { ok: false, error: 'No webhook URL is set for this connection.' };
  const started = Date.now();
  try {
    const secret = await connectionsDb.getWebhookSecret(connectionId);
    if (!secret) return { ok: false, error: 'The signing secret could not be read.' };
    const at = Date.now();
    const body = JSON.stringify({
      event: 'webhook.test', connectionId: row.id, connectionName: row.name, timestamp: at,
      data: { message: 'This is a test event from the dashboard.' },
    });
    const ts = Math.floor(at / 1000);
    const res = await safeRequest({
      url, method: 'POST', body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'webhook-delivery/1',
        'X-ADVIX-Event': 'webhook.test',
        'X-ADVIX-Delivery': crypto.randomUUID(),
        'X-ADVIX-Timestamp': String(ts),
        'X-ADVIX-Signature': `sha256=${appCrypto.signWebhook(secret, ts, body)}`,
      },
      timeoutMs: setting.WEBHOOK_TIMEOUT_MS, maxBytes: 64 * 1024, maxRedirects: 0,
    });
    const ms = Date.now() - started;
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, ms };
    return { ok: false, status: res.status, ms, error: `The receiver answered with status ${res.status}.` };
  } catch (err) {
    const ms = Date.now() - started;
    if (err && err.name === 'UrlSafetyError') return { ok: false, ms, error: 'That address is not allowed (private or unsafe destination).' };
    return { ok: false, ms, error: 'The receiver could not be reached or did not answer in time.' };
  }
}

// Hourly sweep (src/retention.js): expires waiting events (the queue timer does
// this too) and removes old delivery log entries and idle queues.
function sweep(now = Date.now()) {
  let n = pruneLogs(now);
  for (const [key, q] of queues) {
    const before = q.items.length;
    pump(q);
    n += before - q.items.length;
    if (!q.items.length && !q.inflight && !q.timer && q.breaker.openUntil <= now && q.breaker.fails === 0) queues.delete(key);
  }
  return n;
}

// Forgets everything held in memory for one connection (all its destinations).
function drop(connectionId) {
  for (const [key, q] of queues) {
    if (q.connectionId !== connectionId) continue;
    if (q.timer) clearTimeout(q.timer);
    queues.delete(key);
  }
  logs.delete(connectionId);
}

// Forgets the queue of one removed extra webhook.
function dropHook(connectionId, hookId) {
  const key = keyOf(connectionId, hookId);
  const q = queues.get(key);
  if (q && q.timer) clearTimeout(q.timer);
  queues.delete(key);
}

function pendingCount() {
  return Array.from(queues.values()).reduce((n, q) => n + q.items.length + q.inflight, 0);
}

// Waits for queued events to be delivered, up to timeoutMs. Stops accepting
// new events first. Events waiting for a retry or behind an open circuit
// breaker are not waited for beyond the limit.
async function flush(timeoutMs) {
  stopping = true;
  const deadline = Date.now() + timeoutMs;
  for (const q of queues.values()) {
    q.items.forEach(i => { i.readyAt = 0; });
    q.breaker.openUntil = 0;
    q.gapUntil = 0;
    pump(q);
  }
  while (Date.now() < deadline) {
    if (pendingCount() === 0) return { remaining: 0 };
    await sleep(100);
  }
  const remaining = pendingCount();
  if (remaining) log.warn('Shutdown reached the time limit with webhook events still queued.', { remaining });
  return { remaining };
}

// For tests and diagnostics. Adds up all destinations of the connection.
function stats(connectionId) {
  let queued = 0, inflight = 0, breakerOpen = false, fails = 0, found = false;
  for (const q of queues.values()) {
    if (q.connectionId !== connectionId) continue;
    found = true;
    queued += q.items.length; inflight += q.inflight;
    if (q.breaker.openUntil > Date.now()) breakerOpen = true;
    fails = Math.max(fails, q.breaker.fails);
  }
  if (!found) return { queued: 0, inflight: 0, breakerOpen: false };
  return { queued, inflight, breakerOpen, consecutiveFailures: fails };
}

module.exports = { enqueue, isEventEnabled, CHAT_EVENTS, flush, drop, dropHook, stats, sendTest, deliveries, pruneLogs, sweep, destinations, SYSTEM_EVENTS, _internals: { classify, retryWindowMs, queues, logs } };
