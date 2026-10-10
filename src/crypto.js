'use strict';

// Everything cryptographic lives here:
//   - ENCRYPTION_KEY validation (the process refuses to start if it is missing or weak)
//   - HKDF key derivation with a distinct context label per purpose
//   - AES-256-GCM encryption for credentials, Signal keys and webhook secrets
//   - API key / webhook secret generation, SHA-256 hashing, HMAC signing
//   - constant-time comparison helpers

const crypto  = require('crypto');
const setting = require('../setting');
const log     = require('./log');

const HKDF_SALT         = Buffer.from('advix-gateway-hkdf-salt-v1', 'utf8');
const LABEL_DATA        = 'gw-data-encryption-v1';
const LABEL_ADMIN_COOKIE = 'gw-admin-cookie-v1';

const MIN_KEY_CHARS = 32;

// ── ENCRYPTION_KEY validation ─────────────────────────────────────────
function validateEncryptionKey(raw) {
  const key = String(raw || '').trim();
  if (!key) {
    return { ok: false, reason: 'ENCRYPTION_KEY is not set.' };
  }
  if (key.length < MIN_KEY_CHARS) {
    return { ok: false, reason: `ENCRYPTION_KEY is too short (${key.length} characters). Use at least ${MIN_KEY_CHARS}; 64 hex characters is recommended.` };
  }
  if (/\s/.test(key)) {
    return { ok: false, reason: 'ENCRYPTION_KEY must not contain spaces or line breaks.' };
  }
  if (/^(replace|change|your|example|sample|secret|password|changeme|xxxx|test)/i.test(key)) {
    return { ok: false, reason: 'ENCRYPTION_KEY looks like a placeholder. Generate a random value.' };
  }
  if (new Set(key).size < 8) {
    return { ok: false, reason: 'ENCRYPTION_KEY has too little variety to be a random value. Generate a new one.' };
  }
  // A short unit repeated over and over (abcabcabc..., 0000..., 1212...)
  for (let unit = 1; unit <= 8; unit++) {
    if (key.length % unit === 0 && key === key.slice(0, unit).repeat(key.length / unit)) {
      return { ok: false, reason: 'ENCRYPTION_KEY is a repeating pattern. Generate a random value.' };
    }
  }
  return { ok: true, reason: null };
}

let dataKey = null;

function init() {
  const check = validateEncryptionKey(setting.ENCRYPTION_KEY);
  if (!check.ok) {
    const err = new Error(check.reason);
    err.code = 'ENCRYPTION_KEY_INVALID';
    throw err;
  }
  log.registerSecret(setting.ENCRYPTION_KEY);
  dataKey = deriveKey(LABEL_DATA);
}

function deriveKey(label) {
  const check = validateEncryptionKey(setting.ENCRYPTION_KEY);
  if (!check.ok) throw new Error(check.reason);
  const ikm = Buffer.from(setting.ENCRYPTION_KEY, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', ikm, HKDF_SALT, label, 32));
}

function getDataKey() {
  if (!dataKey) init();
  return dataKey;
}

// ── AES-256-GCM ───────────────────────────────────────────────────────
// Stored form: "v1:" + base64( iv(12) | authTag(16) | ciphertext )
// `aad` binds the ciphertext to where it is stored, so a value copied to a
// different row or column fails authentication instead of decrypting.
function encrypt(plaintext, aad) {
  const iv     = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getDataKey(), iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const body = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag  = cipher.getAuthTag();
  return 'v1:' + Buffer.concat([iv, tag, body]).toString('base64');
}

function decrypt(token, aad) {
  if (typeof token !== 'string' || !token.startsWith('v1:')) {
    throw new Error('Unrecognized encrypted value format.');
  }
  const buf = Buffer.from(token.slice(3), 'base64');
  if (buf.length < 29) throw new Error('Encrypted value is truncated.');
  const iv   = buf.subarray(0, 12);
  const tag  = buf.subarray(12, 28);
  const body = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', getDataKey(), iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

// ── Keys, secrets, hashes, signatures ─────────────────────────────────
function generateApiKey()       { return 'gwk_' + crypto.randomBytes(32).toString('base64url'); }
function generateSigningSecret() { return 'whsec_' + crypto.randomBytes(32).toString('base64url'); }

function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key), 'utf8').digest('hex');
}

function constantTimeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  if (x.length === 0 || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

// The signature covers "<timestamp>.<raw body>" so a captured request cannot
// be replayed later with a fresh timestamp.
function signWebhook(secret, timestampSec, rawBody) {
  return crypto.createHmac('sha256', String(secret)).update(`${timestampSec}.${rawBody}`, 'utf8').digest('hex');
}

module.exports = {
  validateEncryptionKey, init, deriveKey,
  encrypt, decrypt,
  generateApiKey, generateSigningSecret, hashApiKey, constantTimeEqualHex, signWebhook,
  LABEL_ADMIN_COOKIE,
};
