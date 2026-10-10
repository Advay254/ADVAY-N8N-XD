'use strict';

// [PATCH] Lightweight, dependency-free admin session tokens + cookie
// helpers. Deliberately not using express-session/cookie-parser — this is
// a single-owner personal dashboard, so a stateless HMAC-signed cookie
// (no server-side session store) is simpler and survives fine across a
// single instance. A restart just means logging back in — the WhatsApp
// session itself is unaffected, this only gates the admin UI.

const crypto    = require('crypto');
const setting   = require('../setting');
const appCrypto = require('./crypto');

const COOKIE_NAME = 'advix_admin';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// The signing key is derived (HKDF) from ENCRYPTION_KEY with a context label
// that is distinct from the one used for data encryption, so the two keys are
// unrelated even though they share a root. ADMIN_PASSWORD is mixed into the
// salt so changing the password still invalidates every existing cookie.
let cachedKey = null;
function secretKey() {
  if (!cachedKey) {
    const salt = crypto.createHash('sha256').update(`admin-cookie|${setting.ADMIN_PASSWORD}`).digest();
    const ikm  = Buffer.from(setting.ENCRYPTION_KEY, 'utf8');
    cachedKey = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, appCrypto.LABEL_ADMIN_COOKIE, 32));
  }
  return cachedKey;
}

function sign(payload) {
  return crypto.createHmac('sha256', secretKey()).update(payload).digest('hex');
}

function issueToken() {
  const expires = Date.now() + TOKEN_TTL_MS;
  const payload = `admin.${expires}`;
  return `${expires}.${sign(payload)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [expiresStr, sig] = token.split('.');
  if (!/^[0-9a-f]+$/i.test(sig || '')) return false;
  const expires = Number(expiresStr);
  if (!expires || Number.isNaN(expires) || expires < Date.now()) return false;
  const expected = sign(`admin.${expires}`);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function setAdminCookie(res) {
  const token = issueToken();
  const maxAgeSec = Math.floor(TOKEN_TTL_MS / 1000);
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${maxAgeSec}; Path=/; HttpOnly; SameSite=Lax`);
}

function clearAdminCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`);
}

function hasValidAdminSession(req) {
  const cookies = parseCookies(req);
  return verifyToken(cookies[COOKIE_NAME]);
}

// ── login rate limiting (per-IP, in-memory) ─────────────────────────────
const MAX_ATTEMPTS   = 5;
const WINDOW_MS      = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MS     = 15 * 60 * 1000; // 15 minutes
const attempts = new Map(); // ip -> { count, windowStart, lockedUntil }

function loginRateLimit(req, res, next) {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  let rec = attempts.get(ip);
  if (rec && rec.lockedUntil && rec.lockedUntil > now) {
    const retryAfterSec = Math.ceil((rec.lockedUntil - now) / 1000);
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      success: false,
      error: `Too many attempts. Try again in ${Math.ceil(retryAfterSec / 60)} minute(s).`,
      retryAfterSec,
    });
  }
  next();
}

function recordLoginFailure(req) {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  let rec = attempts.get(ip);
  if (!rec || now - rec.windowStart > WINDOW_MS) {
    rec = { count: 0, windowStart: now, lockedUntil: 0 };
  }
  rec.count += 1;
  if (rec.count >= MAX_ATTEMPTS) {
    rec.lockedUntil = now + LOCKOUT_MS;
  }
  attempts.set(ip, rec);
  return rec;
}

function recordLoginSuccess(req) {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  attempts.delete(ip);
}

module.exports = {
  setAdminCookie, clearAdminCookie, hasValidAdminSession,
  loginRateLimit, recordLoginFailure, recordLoginSuccess,
  MAX_ATTEMPTS,
};
