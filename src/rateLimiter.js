'use strict';

/**
 * Two independent layers of protection:
 *
 * 1. apiRateLimit: a sliding-window limiter for authenticated HTTP routes.
 *    Keyed by connection id (API key callers and dashboard calls that name a
 *    connection), so one connection's traffic never eats another's allowance.
 *
 * 2. Outbound WhatsApp sends are paced and limited per connection by the
 *    safety engine (src/safety), not here.
 *
 * Everything is in memory and uses fixed constants (no environment variables).
 */

const API_WINDOW_MS = 60_000;
const API_MAX_REQS  = 120;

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

// Per-connection dropping of the counters above (the WhatsApp send gate that
// used to live here is now the safety engine in src/safety).
function dropGate(connId) {
  apiHits.delete(connId);
}

// Hourly sweep (src/retention.js): hits older than the window are useless.
function sweep(now = Date.now()) {
  let n = 0;
  for (const [k, hits] of apiHits) {
    const keep = hits.filter(t => now - t < API_WINDOW_MS);
    if (keep.length) apiHits.set(k, keep); else { apiHits.delete(k); n++; }
  }
  return n;
}

module.exports = { apiRateLimit, dropGate, sweep };
