'use strict';

const setting = require('../setting');
const { hasValidAdminSession, hasSessionCookie } = require('./adminAuth');
const db            = require('./db/pool');
const connectionsDb = require('./db/connections');
const { getConnectionStatus } = require('./connection');

// ── Failed-key throttle (per IP) ──────────────────────────────────────
const FAIL_WINDOW_MS = 5 * 60_000;
const FAIL_MAX       = 30;
const failures = new Map(); // ip -> { count, since }

function tooManyFailures(req) {
  const rec = failures.get(req.ip);
  if (!rec) return false;
  if (Date.now() - rec.since > FAIL_WINDOW_MS) { failures.delete(req.ip); return false; }
  return rec.count >= FAIL_MAX;
}
function noteFailure(req) {
  const now = Date.now();
  const rec = failures.get(req.ip);
  if (!rec || now - rec.since > FAIL_WINDOW_MS) failures.set(req.ip, { count: 1, since: now });
  else rec.count += 1;
  if (failures.size > 5000) failures.delete(failures.keys().next().value);
}

function dbUnavailable(res) {
  const s = db.publicState();
  return res.status(503).json({
    success: false,
    error: `The database is not ready (state: ${s.state}). Retry shortly.`,
    database: s,
  });
}

// Blocks management routes while the database is down.
function requireDb(req, res, next) {
  if (db.isReady()) return next();
  return dbUnavailable(res);
}

// Admin dashboard login only (cookie).
function requireAdmin(req, res, next) {
  if (hasValidAdminSession(req)) return next();
  return res.status(401).json({ success: false, error: 'Unauthorized: sign in to the dashboard.' });
}

// Browser-navigation guard for the dashboard HTML page itself.
// A cookie that is present but no longer valid means the session ended, so the
// login page can say so.
function requireAdminPage(req, res, next) {
  if (hasValidAdminSession(req)) return next();
  const reason = hasSessionCookie(req) ? '?reason=expired' : '';
  return res.redirect(`${setting.ADMIN_BASE}/login${reason}`);
}

/**
 * Resolves WHICH connection a request acts on, and proves the caller may.
 *
 *  - X-API-Key header: the key identifies exactly one connection and the
 *    request acts on it. If the path also names a connection
 *    (/sessions/:name/...) it must be that same connection, otherwise 403, so
 *    a key can never touch another connection. A bad key is a 401 even if an
 *    admin cookie is also present. Keys in the query string are not accepted.
 *  - Admin cookie: must name the connection through /sessions/:name/...
 *    An unscoped path gets a clear error saying which form to use. A name that
 *    does not exist is a 404 (nothing is created).
 *
 * Sets req.connection (registry row, no secrets), req.connId, req.authKind.
 */
async function connectionAuth(req, res, next) {
  try {
    const nameParam = req.params && req.params.name ? connectionsDb.normalizeName(req.params.name) : null;
    const header = req.headers['x-api-key'];

    if (header) {
      if (tooManyFailures(req)) {
        return res.status(429).json({ success: false, error: 'Too many failed attempts. Try again in a few minutes.' });
      }
      const row = await connectionsDb.resolveByApiKey(String(header));
      if (!row) {
        noteFailure(req);
        return res.status(401).json({ success: false, error: 'Unauthorized: invalid API key.' });
      }
      if (nameParam && nameParam !== row.name) {
        return res.status(403).json({ success: false, error: 'This API key belongs to a different connection.' });
      }
      req.connection = row; req.connId = row.id; req.authKind = 'key';
      return next();
    }

    if (hasValidAdminSession(req)) {
      if (!nameParam) {
        return res.status(400).json({
          success: false,
          error: 'No connection specified. Call /sessions/<connection-name>/... when signed in to the dashboard, or send a connection API key in the X-API-Key header.',
        });
      }
      const row = await connectionsDb.resolveByName(nameParam);
      if (!row) return res.status(404).json({ success: false, error: `No connection named "${nameParam}".` });
      req.connection = row; req.connId = row.id; req.authKind = 'admin';
      return next();
    }

    return res.status(401).json({
      success: false,
      error: 'Unauthorized: send a connection API key in the X-API-Key header, or sign in to the dashboard.',
    });
  } catch (err) {
    if (err && err.code === 'DB_UNAVAILABLE') return dbUnavailable(res);
    return next(err);
  }
}

function checkConnection(req, res, next) {
  const { status } = getConnectionStatus(req.connId);
  if (status !== 'connected') {
    return res.status(503).json({
      success: false,
      error:   `WhatsApp not connected. Current status: "${status}".`,
      status,
    });
  }
  next();
}

// Hourly sweep (src/retention.js): failure counters older than their window.
function sweepFailures(now = Date.now()) {
  let n = 0;
  for (const [ip, rec] of failures) if (now - rec.since > FAIL_WINDOW_MS) { failures.delete(ip); n++; }
  return n;
}

module.exports = { requireDb, requireAdmin, requireAdminPage, connectionAuth, checkConnection, sweepFailures };
