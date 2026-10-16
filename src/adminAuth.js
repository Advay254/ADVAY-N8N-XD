'use strict';

// Admin authentication.
//
//   Credentials   ADMIN_USERNAME / ADMIN_PASSWORD stay plain environment
//                 variables. At startup the password is hashed with scrypt and
//                 a random in-memory salt; logins are compared against that
//                 hash in constant time. The plain password is not logged,
//                 stored anywhere else, or returned by any route.
//   Sessions      Stateless signed tokens. Each login gets its own token with
//                 a random id, an issue time and a fixed expiry exactly 6 hours
//                 later. Activity never extends it. The expiry is inside the
//                 signed token, so a copied cookie cannot outlive it.
//   Signing key   HKDF of ENCRYPTION_KEY, salted with a fingerprint of the
//                 admin password, so changing the password signs everyone out.
//   Throttling    Per-IP lockout, plus a global progressive slowdown so a
//                 distributed guesser gains nothing, and a random delay on
//                 every failure.

const crypto    = require('crypto');
const setting   = require('../setting');
const appCrypto = require('./crypto');
const log       = require('./log');

const COOKIE_NAME = '__Host-advix_admin';   // __Host- requires Secure, Path=/, no Domain
const SESSION_MS  = setting.ADMIN_SESSION_HOURS * 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

let configured    = false;
let salt          = null;
let passwordHash  = null;
let usernameDigest = null;
let signingKey    = null;
let weakPassword  = false;

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();

function scryptAsync(password) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function passwordLooksWeak(pw) {
  if (pw.length < 12) return true;
  if (new Set(pw).size < 6) return true;
  if (/^(password|admin|letmein|qwerty|123456|changeme|welcome)/i.test(pw)) return true;
  return false;
}

// Called once at startup, before the server accepts requests.
function init() {
  const username = setting.ADMIN_USERNAME;
  const password = setting.ADMIN_PASSWORD;
  if (!username || !password) {
    configured = false;
    log.warn('ADMIN_USERNAME or ADMIN_PASSWORD is not set. Admin login is disabled.');
    return;
  }
  weakPassword = passwordLooksWeak(password);
  if (weakPassword) {
    log.warn('ADMIN_PASSWORD is short or weak. Use at least 12 characters, ideally a long random value.');
  }

  salt           = crypto.randomBytes(16);
  passwordHash   = crypto.scryptSync(password, salt, 64, SCRYPT);
  usernameDigest = sha256(username);

  // Fingerprint of the password, derived under the encryption key, then used to
  // salt the session signing key. Not reversible and never stored.
  const fpKey = appCrypto.deriveKey('gw-admin-fingerprint-v1');
  const fingerprint = crypto.createHmac('sha256', fpKey).update(password, 'utf8').digest();
  signingKey = Buffer.from(crypto.hkdfSync(
    'sha256', Buffer.from(setting.ENCRYPTION_KEY, 'utf8'), fingerprint, appCrypto.LABEL_ADMIN_COOKIE, 32));

  // The plain password is no longer needed anywhere in this process.
  setting.ADMIN_PASSWORD = '';
  configured = true;
}

function isConfigured() { return configured; }

// True when the admin password is short or weak. Only a yes or no is kept; the
// password itself is never stored.
function isPasswordWeak() { return weakPassword; }

// ── Credential check ──────────────────────────────────────────────────
// Always does the same work whether the user name, the password, both or
// neither is wrong, so neither timing nor the response reveals which.
const VERIFY_CONCURRENCY = 3;
const VERIFY_QUEUE_MAX   = 30;
let verifying = 0;
const verifyQueue = [];

function acquireVerifySlot() {
  if (verifying < VERIFY_CONCURRENCY) { verifying++; return Promise.resolve(true); }
  if (verifyQueue.length >= VERIFY_QUEUE_MAX) return Promise.resolve(false);
  return new Promise(resolve => verifyQueue.push(resolve));
}
function releaseVerifySlot() {
  const next = verifyQueue.shift();
  if (next) next(true); else verifying--;
}

async function verifyCredentials(username, password) {
  const userOk = crypto.timingSafeEqual(sha256(String(username).slice(0, 256)), usernameDigest);
  const derived = await scryptAsync(String(password).slice(0, 1024));
  const passOk = crypto.timingSafeEqual(derived, passwordHash);
  return userOk && passOk;
}

// ── Session tokens ────────────────────────────────────────────────────
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hmac = (data) => crypto.createHmac('sha256', signingKey).update(data).digest();

const revoked = new Map(); // jti -> exp, so a signed-out token cannot be reused
function pruneRevoked() {
  const now = Date.now();
  for (const [jti, exp] of revoked) if (exp <= now) revoked.delete(jti);
  while (revoked.size > 2000) revoked.delete(revoked.keys().next().value);
}

function issueSession() {
  const now = Date.now();
  const payload = { v: 1, jti: b64u(crypto.randomBytes(16)), iat: now, exp: now + SESSION_MS };
  const body = b64u(JSON.stringify(payload));
  return { token: `${body}.${b64u(hmac(body))}`, exp: payload.exp };
}

function verifySession(token) {
  if (!configured || typeof token !== 'string' || token.length > 600) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;

  let given;
  try { given = Buffer.from(sig, 'base64url'); } catch { return null; }
  const expected = hmac(body);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!p || p.v !== 1 || typeof p.jti !== 'string') return null;
  if (!Number.isFinite(p.iat) || !Number.isFinite(p.exp)) return null;
  const now = Date.now();
  if (p.exp <= now) return null;                         // expired
  if (p.iat > now + 60_000) return null;                 // issued in the future
  if (p.exp - p.iat > SESSION_MS + 1000) return null;    // lifetime longer than allowed
  if (revoked.has(p.jti)) return null;
  return p;
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header || header.length > 4096) return out;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    let v = pair.slice(idx + 1).trim();
    try { v = decodeURIComponent(v); } catch { continue; }
    if (k) out[k] = v;
  }
  return out;
}

function getSession(req) {
  return verifySession(parseCookies(req)[COOKIE_NAME]);
}
function hasValidAdminSession(req) { return !!getSession(req); }
function hasSessionCookie(req) { return Object.prototype.hasOwnProperty.call(parseCookies(req), COOKIE_NAME); }

const COOKIE_FLAGS = 'Path=/; HttpOnly; Secure; SameSite=Strict';

function setAdminCookie(res) {
  const { token, exp } = issueSession();
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(SESSION_MS / 1000)}; ${COOKIE_FLAGS}`);
  return exp;
}

function clearAdminCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${COOKIE_FLAGS}`);
}

function revokeSession(req) {
  const s = getSession(req);
  if (s) { pruneRevoked(); revoked.set(s.jti, s.exp); }
}

// ── Login throttling ──────────────────────────────────────────────────
const IP_MAX_FAILURES = 5;
const IP_WINDOW_MS    = 15 * 60 * 1000;
const IP_LOCKOUT_MS   = 15 * 60 * 1000;
const ipAttempts = new Map(); // ip -> { count, windowStart, lockedUntil }

const GLOBAL_WINDOW_MS     = 10 * 60 * 1000;
const GLOBAL_FREE_FAILURES = 10;      // failures across ALL addresses before any slowdown
const GLOBAL_STEP_MS       = 400;     // extra delay per failure beyond that
const GLOBAL_MAX_DELAY_MS  = 10_000;  // never longer, so the real admin is never locked out
const globalFailures = [];
const MAX_INFLIGHT   = 40;
let inflight = 0;

function globalDelayMs() {
  const cutoff = Date.now() - GLOBAL_WINDOW_MS;
  while (globalFailures.length && globalFailures[0] < cutoff) globalFailures.shift();
  const over = globalFailures.length - GLOBAL_FREE_FAILURES;
  return over > 0 ? Math.min(GLOBAL_MAX_DELAY_MS, over * GLOBAL_STEP_MS) : 0;
}

function ipLockRemainingMs(ip) {
  const rec = ipAttempts.get(ip);
  return rec && rec.lockedUntil > Date.now() ? rec.lockedUntil - Date.now() : 0;
}

function recordFailure(ip) {
  const now = Date.now();
  globalFailures.push(now);
  if (globalFailures.length > 5000) globalFailures.shift();
  let rec = ipAttempts.get(ip);
  if (!rec || now - rec.windowStart > IP_WINDOW_MS) rec = { count: 0, windowStart: now, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= IP_MAX_FAILURES) rec.lockedUntil = now + IP_LOCKOUT_MS;
  ipAttempts.set(ip, rec);
  if (ipAttempts.size > 10000) ipAttempts.delete(ipAttempts.keys().next().value);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * attemptLogin(ip, username, password)
 * -> { ok:true } | { ok:false, status, error, retryAfterSec? }
 * The same error text is returned for a wrong user name and a wrong password.
 */
async function attemptLogin(ip, username, password) {
  if (!configured) {
    return { ok: false, status: 503, error: 'Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD.' };
  }

  const lock = ipLockRemainingMs(ip);
  if (lock > 0) {
    const retryAfterSec = Math.ceil(lock / 1000);
    return { ok: false, status: 429, retryAfterSec, error: `Too many failed attempts. Try again in ${Math.ceil(retryAfterSec / 60)} minute(s).` };
  }
  if (inflight >= MAX_INFLIGHT) {
    return { ok: false, status: 429, retryAfterSec: 5, error: 'The server is busy. Try again in a few seconds.' };
  }

  inflight++;
  try {
    const delay = globalDelayMs();
    if (delay > 0) await sleep(delay);

    if (!(await acquireVerifySlot())) {
      return { ok: false, status: 429, retryAfterSec: 5, error: 'The server is busy. Try again in a few seconds.' };
    }
    let good = false;
    try { good = await verifyCredentials(username, password); }
    finally { releaseVerifySlot(); }

    if (good) { ipAttempts.delete(ip); return { ok: true }; }

    recordFailure(ip);
    await sleep(150 + crypto.randomInt(0, 300)); // small random delay on every failure
    const nowLocked = ipLockRemainingMs(ip) > 0;
    return {
      ok: false, status: 401,
      error: nowLocked
        ? 'Too many failed attempts. This address is temporarily locked out.'
        : 'Invalid username or password.',
    };
  } finally {
    inflight--;
  }
}

// Hourly sweep (src/retention.js): signed-out tokens that have expired anyway,
// login attempt counters past their window and old failure times.
function sweep(now = Date.now()) {
  let n = 0;
  for (const [jti, exp] of revoked) if (exp <= now) { revoked.delete(jti); n++; }
  for (const [ip, rec] of ipAttempts) {
    if (rec.lockedUntil <= now && now - rec.windowStart > IP_WINDOW_MS) { ipAttempts.delete(ip); n++; }
  }
  const cutoff = now - GLOBAL_WINDOW_MS;
  while (globalFailures.length && globalFailures[0] < cutoff) { globalFailures.shift(); n++; }
  return n;
}

module.exports = {
  sweep, init, isConfigured, isPasswordWeak, attemptLogin,
  setAdminCookie, clearAdminCookie, hasValidAdminSession, hasSessionCookie, getSession, revokeSession,
  COOKIE_NAME, SESSION_MS,
};
