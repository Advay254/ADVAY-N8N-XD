'use strict';

// Webhook delivery, one small queue per connection.
//
// - Destination, signing secret and the list of forwarded event types all
//   belong to the connection. Nothing is read from environment variables.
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
// Reliability:
//   - enqueue() never waits. WhatsApp event handling is never held up by a
//     slow or dead receiver.
//   - Several deliveries run at once per connection, so one slow request does
//     not stall the ones behind it. Events can therefore arrive slightly out
//     of order; every payload carries a timestamp.
//   - A failed delivery is retried later with exponential backoff and random
//     jitter WITHOUT blocking the other events.
//   - The queue is bounded; the oldest events are dropped when it is full.
//   - A circuit breaker opens after repeated failures: while it is open the
//     receiver is not contacted at all, then a single probe request decides
//     whether to resume. The wait grows each time the probe fails.
//   - System events (send.completed, send.failed, connection.paused,
//     connection.resumed) are always delivered to a connection that has a
//     webhook URL, whatever its event filter says.

const crypto    = require('crypto');
const setting   = require('../setting');
const log       = require('./log');
const appCrypto = require('./crypto');
const connectionsDb = require('./db/connections');
const { safeRequest } = require('./safeFetch');

const CONCURRENCY          = 4;
const RETRY_BASE_MS        = 2_000;
const BREAKER_THRESHOLD    = 5;          // consecutive failed attempts
const BREAKER_BASE_MS      = 30_000;
const BREAKER_MAX_MS       = 10 * 60_000;

const SYSTEM_EVENTS = ['send.completed', 'send.failed', 'connection.paused', 'connection.resumed'];

const queues = new Map(); // connectionId -> queue
let stopping = false;

function getQueue(connectionId) {
  let q = queues.get(connectionId);
  if (!q) {
    q = { items: [], inflight: 0, timer: null, droppedAt: 0,
          breaker: { fails: 0, openUntil: 0, step: 0, probing: false, loggedAt: 0 } };
    queues.set(connectionId, q);
  }
  return q;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function jittered(ms) { return Math.round(ms * (0.7 + Math.random() * 0.6)); }

// True when this connection has a destination and wants this event type.
// Callers use it to skip expensive work (such as media downloads) early.
function isEventEnabled(connectionId, event) {
  const row = connectionsDb.peek(connectionId);
  if (!row || !row.webhookUrl) return false;
  if (SYSTEM_EVENTS.includes(event)) return true;
  return row.settings.events.includes(event);
}

function enqueue(connectionId, event, data) {
  if (stopping || !isEventEnabled(connectionId, event)) return;
  const q = getQueue(connectionId);
  if (q.items.length >= setting.WEBHOOK_QUEUE_MAX) {
    q.items.shift();
    if (Date.now() - q.droppedAt > 60_000) {
      q.droppedAt = Date.now();
      log.warn('Webhook queue is full; dropping the oldest events. The receiver is too slow or unreachable.', { connectionId });
    }
  }
  q.items.push({ event, data, at: Date.now(), deliveryId: crypto.randomUUID(), attempts: 0, readyAt: 0 });
  pump(connectionId, q);
}

// Starts as many deliveries as the limits allow and arms a timer for the
// earliest item that is not ready yet. Never throws, never awaits.
function pump(connectionId, q) {
  if (q.timer) { clearTimeout(q.timer); q.timer = null; }
  const now = Date.now();
  const b = q.breaker;
  let nextWake = Infinity;

  if (b.openUntil > now) {
    nextWake = b.openUntil;           // circuit open: nothing is sent until then
  } else {
    const halfOpen = b.fails >= BREAKER_THRESHOLD;   // one probe at a time
    const limit = halfOpen ? 1 : CONCURRENCY;
    for (let i = 0; i < q.items.length && q.inflight < limit; ) {
      const item = q.items[i];
      if (item.readyAt > now) { nextWake = Math.min(nextWake, item.readyAt); i++; continue; }
      q.items.splice(i, 1);
      q.inflight += 1;
      attempt(connectionId, q, item).catch(err => {
        log.error('Webhook worker crashed', { message: err && err.message });
      });
    }
    for (const item of q.items) if (item.readyAt > now) nextWake = Math.min(nextWake, item.readyAt);
  }

  if (nextWake !== Infinity && !stopping) {
    q.timer = setTimeout(() => { q.timer = null; pump(connectionId, q); }, Math.max(50, nextWake - Date.now()));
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
      connection: row && row.name, retryInSeconds: Math.round((b.openUntil - Date.now()) / 1000),
    });
  }
}

async function attempt(connectionId, q, item) {
  const row = connectionsDb.peek(connectionId);
  try {
    if (!row || !row.webhookUrl) return;                 // webhook removed while queued: nothing to do
    const secret = await connectionsDb.getWebhookSecret(connectionId);
    if (!secret) return;                                  // connection deleted

    const body = JSON.stringify({
      event: item.event,
      connectionId: row.id,
      connectionName: row.name,
      timestamp: item.at,
      data: item.data,
    });
    const ts = Math.floor(Date.now() / 1000);
    const res = await safeRequest({
      url: row.webhookUrl,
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
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`Receiver answered with status ${res.status}.`);
      err.status = res.status;
      throw err;
    }
    q.breaker.fails = 0;
    q.breaker.step = 0;
  } catch (err) {
    if (err && err.name === 'UrlSafetyError') {
      log.warn('Webhook destination refused', { connection: row && row.name, event: item.event, message: err.message });
    } else {
      item.attempts += 1;
      q.breaker.fails += 1;
      if (q.breaker.fails >= BREAKER_THRESHOLD) openBreaker(q, row);
      const max = Math.max(1, setting.WEBHOOK_RETRIES);
      if (item.attempts < max && !stopping) {
        item.readyAt = Date.now() + jittered(RETRY_BASE_MS * Math.pow(2, item.attempts - 1));
        q.items.push(item);                               // retried later, others keep flowing
      } else {
        log.warn('Webhook delivery failed', {
          connection: row && row.name, event: item.event, attempts: item.attempts,
          status: (err && err.status) || undefined, code: (err && err.code) || undefined,
          message: err && err.message,
        });
      }
    }
  } finally {
    q.inflight -= 1;
    if (queues.get(connectionId) === q) pump(connectionId, q);
  }
}

// One signed test delivery, sent right now and never retried or queued. Used by
// the dashboard's Test webhook button. Returns a plain result, never throws.
async function sendTest(connectionId) {
  const row = connectionsDb.peek(connectionId);
  if (!row || !row.webhookUrl) return { ok: false, error: 'No webhook URL is set for this connection.' };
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
      url: row.webhookUrl, method: 'POST', body,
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

function drop(connectionId) {
  const q = queues.get(connectionId);
  if (q && q.timer) clearTimeout(q.timer);
  queues.delete(connectionId);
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
  for (const [id, q] of queues) {
    q.items.forEach(i => { i.readyAt = 0; });
    q.breaker.openUntil = 0;
    pump(id, q);
  }
  while (Date.now() < deadline) {
    if (pendingCount() === 0) return { remaining: 0 };
    await sleep(100);
  }
  const remaining = pendingCount();
  if (remaining) log.warn('Shutdown reached the time limit with webhook events still queued.', { remaining });
  return { remaining };
}

// For tests and diagnostics.
function stats(connectionId) {
  const q = queues.get(connectionId);
  if (!q) return { queued: 0, inflight: 0, breakerOpen: false };
  return { queued: q.items.length, inflight: q.inflight, breakerOpen: q.breaker.openUntil > Date.now(), consecutiveFailures: q.breaker.fails };
}

module.exports = { enqueue, isEventEnabled, flush, drop, stats, sendTest, SYSTEM_EVENTS };
