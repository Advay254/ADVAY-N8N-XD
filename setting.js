'use strict';

// Central configuration. Only the environment variables listed in
// .env.example are read here. Everything else that used to be an
// environment variable is now either a per-connection setting stored in the
// database, or one of the constants at the bottom of this file.

require('dotenv').config();

const SSL_MODES = ['require', 'verify', 'off'];
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

function clampInt(raw, fallback, min, max) {
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// A CA certificate pasted into a single-line environment variable usually
// arrives with literal "\n" sequences instead of real line breaks, or as a
// base64 blob. Accept all three forms.
function normalizePem(raw) {
  let v = String(raw || '').trim();
  if (!v) return '';
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).trim();
  if (v.includes('\\n')) v = v.replace(/\\n/g, '\n');
  if (!v.includes('-----BEGIN')) {
    try {
      const decoded = Buffer.from(v, 'base64').toString('utf8');
      if (decoded.includes('-----BEGIN')) v = decoded.trim();
    } catch { /* leave as is, the TLS layer will report it */ }
  }
  return v;
}

const sslRaw = String(process.env.DATABASE_SSL || 'require').trim().toLowerCase();
const logRaw = String(process.env.LOG_LEVEL || 'warn').trim().toLowerCase();
const port   = clampInt(process.env.PORT, 3000, 1, 65535);

// ADMIN_PATH (optional): where the login page and dashboard live. Anything the
// owner chooses is accepted. Empty means the plain /login and /dashboard.
// Each segment is URL-encoded so the value can contain any characters. The
// browser would collapse "." and ".." segments, so those are renamed.
function normalizeAdminPath(raw) {
  const v = String(raw || '').trim();
  if (!v) return { base: '', adjusted: false };
  let adjusted = false;
  const segs = v.split('/').filter(Boolean).map(seg => {
    if (seg === '.' || seg === '..') { adjusted = true; return seg === '.' ? 'dot' : 'dotdot'; }
    return encodeURIComponent(seg);
  });
  return { base: segs.length ? '/' + segs.join('/') : '', adjusted };
}
const adminPath = normalizeAdminPath(process.env.ADMIN_PATH);

const configErrors = [];
if (!SSL_MODES.includes(sslRaw)) {
  configErrors.push(`DATABASE_SSL must be one of: ${SSL_MODES.join(', ')} (got "${sslRaw}").`);
}

const setting = {
  // ── Environment variables ──────────────────────────────────────────
  DATABASE_URL:     String(process.env.DATABASE_URL || '').trim(),
  DATABASE_SSL:     SSL_MODES.includes(sslRaw) ? sslRaw : 'require',
  DATABASE_CA_CERT: normalizePem(process.env.DATABASE_CA_CERT),
  ENCRYPTION_KEY:   String(process.env.ENCRYPTION_KEY || '').trim(),
  MAX_CONNECTIONS:  clampInt(process.env.MAX_CONNECTIONS, 3, 1, 50),
  ADMIN_USERNAME:   process.env.ADMIN_USERNAME || '',
  ADMIN_PASSWORD:   process.env.ADMIN_PASSWORD || '',
  PORT:             port,
  BASE_URL:         String(process.env.BASE_URL || `http://localhost:${port}`).trim().replace(/\/+$/, ''),
  LOG_LEVEL:        LOG_LEVELS.includes(logRaw) ? logRaw : 'warn',
  ADMIN_BASE:       adminPath.base,            // '' or '/something'
  ADMIN_PATH_ADJUSTED: adminPath.adjusted,

  CONFIG_ERRORS: configErrors,

  // ── Constants (formerly environment variables) ─────────────────────
  SERVICE_NAME:         'ADVIX-MD',
  ADMIN_SESSION_HOURS:  6,      // fixed admin login lifetime, not extended by activity
  DEFAULT_MAX_MEDIA_MB: 20,     // default for each connection's "maximum file size" setting
  HARD_MAX_MEDIA_MB:    50,     // ceiling the per-connection setting can never exceed
  MEDIA_LINK_TTL_SEC:   7 * 60, // signed inbound-media links expire after this, and the file is deleted at the same moment
  WEBHOOK_RETRIES:      10,     // most delivery attempts per event; the retry window (5 minutes at most) ends them sooner
  WEBHOOK_TIMEOUT_MS:   10_000,
  WEBHOOK_QUEUE_MAX:    500,    // per connection; oldest events are dropped beyond this
  HANDSHAKE_SETTLE_MS:  3000,   // wait after opening a fresh socket before asking for a pairing code
};

// Production means the public URL is https. Webhook and media URLs must then be https.
setting.IS_PRODUCTION = setting.BASE_URL.startsWith('https://');

module.exports = setting;
