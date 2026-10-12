'use strict';

// Webhook delivery, one ordered queue per connection.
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
// - Delivery is retried, never blocks WhatsApp event handling, and flush()
//   lets a graceful shutdown wait for what is already queued.

const crypto    = require('crypto');
const setting   = require('../setting');
const log       = require('./log');
const appCrypto = require('./crypto');
const connectionsDb = require('./db/connections');
const { safeRequest } = require('./safeFetch');

const queues = new Map(); // connectionId -> { items: [], running: boolean, droppedAt: number }
let stopping = false;

function getQueue(connectionId) {
  let q = queues.get(connectionId);
  if (!q) { q = { items: [], running: false, inflight: false, droppedAt: 0 }; queues.set(connectionId, q); }
  return q;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// True when this connection has a destination and wants this event type.
// Callers use it to skip expensive work (such as media downloads) early.
function isEventEnabled(connectionId, event) {
  const row = connectionsDb.peek(connectionId);
  if (!row || !row.webhookUrl) return false;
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
  q.items.push({ event, data, at: Date.now(), deliveryId: crypto.randomUUID() });
  if (!q.running) drain(connectionId, q).catch(err => log.error('Webhook worker crashed', { message: err && err.message }));
}

async function deliver(connectionId, item) {
  const row = connectionsDb.peek(connectionId);
  if (!row || !row.webhookUrl) return true; // webhook removed while queued: nothing to do

  const body = JSON.stringify({
    event: item.event,
    connectionId: row.id,
    connectionName: row.name,
    timestamp: item.at,
    data: item.data,
  });

  const max = Math.max(1, setting.WEBHOOK_RETRIES);
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      const secret = await connectionsDb.getWebhookSecret(connectionId);
      if (!secret) return true; // connection deleted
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
      return true;
    } catch (err) {
      const status = err && err.status;
      if ((err && err.name === 'UrlSafetyError') || attempt === max || stopping) {
        log.warn('Webhook delivery failed', {
          connection: row.name, event: item.event, attempts: attempt,
          status: status || undefined, code: (err && err.code) || undefined,
          message: err && err.message,
        });
        return false;
      }
      await sleep(attempt * 2_000);
    }
  }
  return false;
}

async function drain(connectionId, q) {
  q.running = true;
  try {
    while (q.items.length) {
      const item = q.items.shift();
      q.inflight = true;
      try { await deliver(connectionId, item); }
      finally { q.inflight = false; }
    }
  } finally {
    q.running = false;
  }
}

function drop(connectionId) { queues.delete(connectionId); }

// Wait for queued events to be delivered, up to timeoutMs. Stops accepting
// new events first.
function pendingCount() {
  return Array.from(queues.values()).reduce((n, q) => n + q.items.length + (q.inflight ? 1 : 0), 0);
}

async function flush(timeoutMs) {
  stopping = true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pendingCount() === 0) return { remaining: 0 };
    await sleep(100);
  }
  const remaining = pendingCount();
  if (remaining) log.warn('Shutdown reached the time limit with webhook events still queued.', { remaining });
  return { remaining };
}

module.exports = { enqueue, isEventEnabled, flush, drop };
