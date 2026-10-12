'use strict';

/**
 * Two independent layers of protection:
 *
 * 1. apiRateLimit: a sliding-window limiter for authenticated HTTP routes.
 *    Keyed by connection id (API key callers and dashboard calls that name a
 *    connection), so one connection's traffic never eats another's allowance.
 *
 * 2. waSendGate: paces outbound WhatsApp sends so a number is not flagged for
 *    bursts or double-sends. Requests are queued and paced, not rejected,
 *    unless the queue backs up past SEND_QUEUE_MAX_WAIT_MS. Every connection
 *    has its own gate: one account's sends never delay another's.
 *
 * Everything is in memory and uses fixed constants (no environment variables).
 */

const API_WINDOW_MS = 60_000;
const API_MAX_REQS  = 120;

const SEND_MIN_INTERVAL_MS       = 1_200;
const SEND_MAX_PER_MINUTE        = 20;
const SEND_RECIPIENT_COOLDOWN_MS = 3_000;
const SEND_QUEUE_MAX_WAIT_MS     = 30_000;

// ── 1. Generic API rate limiter ───────────────────────────────────────
const apiHits = new Map(); // key -> timestamps[]

function apiRateLimit(req, res, next) {
  const key = req.connId || req.ip;
  const now = Date.now();

  const hits = (apiHits.get(key) || []).filter(t => now - t < API_WINDOW_MS);
  hits.push(now);
  apiHits.set(key, hits);
  if (apiHits.size > 1000) apiHits.delete(apiHits.keys().next().value);

  if (hits.length > API_MAX_REQS) {
    const retryAfterSec = Math.ceil(API_WINDOW_MS / 1000);
    res.setHeader('Retry-After', retryAfterSec);
    return res.status(429).json({
      success: false,
      error: `Rate limit exceeded: max ${API_MAX_REQS} requests per ${API_WINDOW_MS / 1000}s.`,
      retryAfterSeconds: retryAfterSec,
    });
  }
  next();
}

// ── 2. Per-connection WhatsApp send gate ──────────────────────────────
const gates = new Map(); // connection id -> gate

function getGate(connId) {
  let g = gates.get(connId);
  if (!g) {
    g = { lastSendAt: 0, sendTimestamps: [], lastSentToJid: new Map(), queueTail: Promise.resolve() };
    gates.set(connId, g);
  }
  return g;
}

function dropGate(connId) {
  gates.delete(connId);
  apiHits.delete(connId);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function acquireSendSlot(connId, jid) {
  const g = getGate(connId);
  const startedAt = Date.now();

  const slot = g.queueTail.then(async () => {
    if (Date.now() - startedAt > SEND_QUEUE_MAX_WAIT_MS) {
      throw new Error(`Send queue backed up: waited over ${SEND_QUEUE_MAX_WAIT_MS}ms. Try again shortly.`);
    }
    const now = Date.now();

    // same-recipient cooldown (catches duplicate triggers and loops)
    const recipientWait = SEND_RECIPIENT_COOLDOWN_MS - (now - (g.lastSentToJid.get(jid) || 0));
    if (recipientWait > 0) await sleep(recipientWait);

    // sustained per-minute cap
    const cutoff = Date.now() - 60_000;
    while (g.sendTimestamps.length && g.sendTimestamps[0] < cutoff) g.sendTimestamps.shift();
    if (g.sendTimestamps.length >= SEND_MAX_PER_MINUTE) {
      const waitMs = Math.max(0, 60_000 - (Date.now() - g.sendTimestamps[0]));
      if (waitMs > 0) await sleep(waitMs);
    }

    // global minimum spacing
    const spacingWait = SEND_MIN_INTERVAL_MS - (Date.now() - g.lastSendAt);
    if (spacingWait > 0) await sleep(spacingWait);

    g.lastSendAt = Date.now();
    g.sendTimestamps.push(g.lastSendAt);
    g.lastSentToJid.set(jid, g.lastSendAt);
    if (g.lastSentToJid.size > 5000) g.lastSentToJid.delete(g.lastSentToJid.keys().next().value);
  });

  g.queueTail = slot.catch(() => {});
  return slot;
}

async function waSendGate(req, res, next) {
  try {
    const raw = req.body?.to || req.body?.chatId;
    const jid = typeof raw === 'string' ? raw.slice(0, 100) : 'unknown';
    await acquireSendSlot(req.connId, jid);
    next();
  } catch (e) {
    res.status(429).json({ success: false, error: e.message });
  }
}

module.exports = { apiRateLimit, waSendGate, acquireSendSlot, dropGate };
