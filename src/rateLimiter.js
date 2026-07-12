'use strict';

const setting = require('../setting');

/**
 * Two independent layers of protection:
 *
 * 1. apiRateLimit — a generic sliding-window limiter for every authenticated
 *    HTTP route (/send, /chats, /contacts, /groups, /status). Protects
 *    against API_KEY brute-forcing and runaway/looping n8n workflows hitting
 *    this server harder than intended.
 *
 * 2. waSendGate — specific to outbound WhatsApp sends. This is the one that
 *    actually protects the WhatsApp account itself: WA's anti-spam systems
 *    ban/flag numbers for sending too fast, sending in bursts, or
 *    double-sending the same recipient. Instead of rejecting requests once a
 *    limit is hit, it queues and paces them — an n8n call still succeeds,
 *    it just gets sent a little later, which is what you actually want for
 *    a webhook-driven bot.
 *
 * Everything here is in-memory (fine for a single-process bot like this
 * one) and fully configurable via env vars, with defaults that are safe out
 * of the box.
 */

// ── 1. Generic API rate limiter ─────────────────────────────────────────

const API_WINDOW_MS = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10); // 1 min
const API_MAX_REQS  = parseInt(process.env.RATE_LIMIT_MAX        || '120',   10); // per window

const apiHits = new Map(); // key -> timestamps[]

function apiRateLimit(req, res, next) {
  // Keyed by API key when present (all n8n calls share one key), falling
  // back to IP so unauthenticated hammering still gets throttled before
  // authMiddleware even runs, if mounted first.
  const key = req.headers['x-api-key'] || req.query.api_key || req.ip;
  const now = Date.now();

  const hits = (apiHits.get(key) || []).filter(t => now - t < API_WINDOW_MS);
  hits.push(now);
  apiHits.set(key, hits);

  // Bound memory: drop the oldest tracked key once we have too many.
  if (apiHits.size > 1000) apiHits.delete(apiHits.keys().next().value);

  if (hits.length > API_MAX_REQS) {
    const retryAfterSec = Math.ceil(API_WINDOW_MS / 1000);
    res.setHeader('Retry-After', retryAfterSec);
    return res.status(429).json({
      success: false,
      error: `Rate limit exceeded — max ${API_MAX_REQS} requests per ${API_WINDOW_MS / 1000}s.`,
      retryAfterSeconds: retryAfterSec,
    });
  }

  next();
}

// ── 2. WhatsApp outbound send gate ──────────────────────────────────────

const SEND_MIN_INTERVAL_MS   = parseInt(process.env.SEND_MIN_INTERVAL_MS   || '1200',  10); // spacing between any two sends
const SEND_MAX_PER_MINUTE    = parseInt(process.env.SEND_MAX_PER_MINUTE    || '20',    10); // sustained cap
const SEND_RECIPIENT_COOLDOWN_MS = parseInt(process.env.SEND_RECIPIENT_COOLDOWN_MS || '3000', 10); // same-jid guard
const SEND_QUEUE_MAX_WAIT_MS = parseInt(process.env.SEND_QUEUE_MAX_WAIT_MS || '30000', 10); // give up and error past this

let lastSendAt = 0;
const sendTimestamps = []; // rolling minute window, for the sustained cap
const lastSentToJid = new Map(); // jid -> timestamp, for the per-recipient cooldown
let queueTail = Promise.resolve(); // serializes all sends through this gate

/**
 * acquireSendSlot(jid) — await this immediately before calling
 * sock.sendMessage(). Resolves once it's safe to send; throws if the
 * request has been waiting in the queue too long (SEND_QUEUE_MAX_WAIT_MS),
 * so a backed-up queue surfaces as a clear error to the caller (and to
 * n8n) instead of silently sending minutes late.
 *
 * The three checks, in order:
 *   - global spacing   (SEND_MIN_INTERVAL_MS between ANY two sends)
 *   - sustained cap    (max SEND_MAX_PER_MINUTE in the trailing 60s)
 *   - recipient cooldown (don't double-send the same jid within
 *     SEND_RECIPIENT_COOLDOWN_MS — catches accidental duplicate n8n
 *     webhook triggers/loops, which is a very common real-world cause of
 *     spam reports against a bot number)
 */
function acquireSendSlot(jid) {
  const startedAt = Date.now();

  // Chain onto the queue so sends are processed one at a time, in order.
  const slot = queueTail.then(async () => {
    if (Date.now() - startedAt > SEND_QUEUE_MAX_WAIT_MS) {
      throw new Error(`Send queue backed up — waited over ${SEND_QUEUE_MAX_WAIT_MS}ms. Try again shortly.`);
    }

    const now = Date.now();

    // Recipient cooldown
    const lastToThisJid = lastSentToJid.get(jid) || 0;
    const recipientWait = SEND_RECIPIENT_COOLDOWN_MS - (now - lastToThisJid);
    if (recipientWait > 0) await sleep(recipientWait);

    // Sustained per-minute cap
    const cutoff = Date.now() - 60_000;
    while (sendTimestamps.length && sendTimestamps[0] < cutoff) sendTimestamps.shift();
    if (sendTimestamps.length >= SEND_MAX_PER_MINUTE) {
      const oldestInWindow = sendTimestamps[0];
      const waitMs = Math.max(0, 60_000 - (Date.now() - oldestInWindow));
      if (waitMs > 0) await sleep(waitMs);
    }

    // Global minimum spacing between any two sends
    const spacingWait = SEND_MIN_INTERVAL_MS - (Date.now() - lastSendAt);
    if (spacingWait > 0) await sleep(spacingWait);

    lastSendAt = Date.now();
    sendTimestamps.push(lastSendAt);
    lastSentToJid.set(jid, lastSendAt);
    if (lastSentToJid.size > 5000) lastSentToJid.delete(lastSentToJid.keys().next().value);
  });

  // Detach from the shared chain so one caller's error doesn't break the
  // queue for everyone after it.
  queueTail = slot.catch(() => {});
  return slot;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Express middleware wrapper — reads `to` from the body, waits for a slot. */
async function waSendGate(req, res, next) {
  try {
    const jid = req.body?.to || req.body?.chatId || 'unknown';
    await acquireSendSlot(jid);
    next();
  } catch (e) {
    res.status(429).json({ success: false, error: e.message });
  }
}

module.exports = { apiRateLimit, waSendGate, acquireSendSlot };
