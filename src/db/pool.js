'use strict';

// Database connection manager.
//
// Design rules:
//   - The HTTP server never waits for the database. start() returns at once
//     and the connect/bootstrap work runs in the background with retries and
//     growing delays.
//   - Nothing in here may throw into the process. Every failure becomes a
//     state change ("failing" plus a short reason) that /health and the
//     dashboard banner display.
//   - SSL is driven only by DATABASE_SSL / DATABASE_CA_CERT. Any ssl* query
//     parameter inside DATABASE_URL is removed, because pg lets the parsed
//     connection string override explicit options and would silently undo
//     the setting (and managed providers use certificates default
//     verification rejects).
//   - The connection string is never logged. The real error code and message
//     are, on every failed attempt.

const { Pool }         = require('pg');
const { EventEmitter } = require('events');
const setting          = require('../../setting');
const log              = require('../log');

const events = new EventEmitter();
events.setMaxListeners(20);

const POOL_MAX            = 5;
const CONNECT_TIMEOUT_MS  = 10_000;
const STATEMENT_TIMEOUT_MS = 15_000;
const QUERY_TIMEOUT_MS    = 20_000;
const IDLE_TIMEOUT_MS     = 30_000;
const KEEPALIVE_DELAY_MS  = 10_000;
const ATTEMPT_HARD_LIMIT_MS = 60_000;
const MONITOR_EVERY_MS    = 10_000;
const SLOW_MS             = 1_500;
const RETRY_FIRST_MS      = 1_500;
const RETRY_MAX_MS        = 30_000;

let pool       = null;
let stopping   = false;
let monitorTimer = null;
let wakeSleep  = null;
let lastFailLogAt = 0;
let lastFailKey   = '';

const state = {
  status: 'connecting',   // connecting | ready | failing
  reason: null,
  attempts: 0,
  latencyMs: null,
  slow: false,
  schemaReady: false,
};

// ── Connection string handling ────────────────────────────────────────
function sanitizeConnectionString(raw) {
  const s = String(raw || '').trim();
  const q = s.indexOf('?');
  if (q === -1) return s;
  const base = s.slice(0, q);
  const kept = s.slice(q + 1).split('&').filter(part => {
    if (!part) return false;
    let key = part.split('=')[0];
    try { key = decodeURIComponent(key); } catch { /* keep raw */ }
    key = key.toLowerCase();
    return !(key.startsWith('ssl') || key === 'uselibpqcompat');
  });
  return kept.length ? `${base}?${kept.join('&')}` : base;
}

// Host and port only, for diagnostics. Never user, password or database.
function describeTarget(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i);
  if (!m) return { host: null, port: null, password: null };
  const authority = m[1];
  const at = authority.lastIndexOf('@');
  const userinfo = at === -1 ? '' : authority.slice(0, at);
  const hostport = at === -1 ? authority : authority.slice(at + 1);
  let host = hostport;
  let port = null;
  const hp = hostport.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  if (hp) { host = hp[1]; port = hp[2] || null; }
  let password = null;
  const colon = userinfo.indexOf(':');
  if (colon !== -1) password = userinfo.slice(colon + 1);
  return { host, port, password };
}

function buildSsl() {
  if (setting.DATABASE_SSL === 'off') return false;
  if (setting.DATABASE_SSL === 'verify') {
    const cfg = { rejectUnauthorized: true };
    if (setting.DATABASE_CA_CERT) cfg.ca = setting.DATABASE_CA_CERT;
    return cfg;
  }
  return { rejectUnauthorized: false }; // "require": encrypted, certificate not verified
}

function buildPoolConfig() {
  return {
    connectionString: sanitizeConnectionString(setting.DATABASE_URL),
    ssl: buildSsl(),
    max: POOL_MAX,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_DELAY_MS,
    application_name: 'advix-gateway',
  };
}

// ── Error description ─────────────────────────────────────────────────
function describeError(err) {
  const e = err || {};
  const nested = Array.isArray(e.errors) && e.errors.length ? e.errors[0] : null;
  const code = String(e.code || (nested && nested.code) || e.name || 'UNKNOWN');
  let message = String(e.message || '');
  if (!message && Array.isArray(e.errors)) {
    message = e.errors.map(x => `${x.address || ''}:${x.port || ''} ${x.code || ''}`.trim()).join('; ');
  }
  message = log.scrub(message || 'no message').replace(/\s+/g, ' ').slice(0, 300);

  const host = describeTarget(setting.DATABASE_URL).host || '';
  let hint = null;

  if (code === 'ENOTFOUND') {
    hint = 'host name not found; check the host in DATABASE_URL';
  } else if (code === 'ECONNREFUSED') {
    hint = 'connection refused; check host and port';
  } else if (['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL'].includes(code)) {
    hint = /^db\..+\.supabase\.co$/i.test(host)
      ? 'Supabase direct host is IPv6 only and Render has no IPv6; use the Supabase pooler connection string in session mode'
      : 'network unreachable; the host may be IPv6 only or blocked';
  } else if (code === 'ETIMEDOUT' || /connection timeout|timeout expired/i.test(message)) {
    hint = `no response within ${CONNECT_TIMEOUT_MS / 1000}s; host unreachable or blocked (check the provider firewall or IP allow-list)`;
  } else if (code === '28P01') {
    hint = 'password authentication failed; check the user and password in DATABASE_URL';
  } else if (code === '28000') {
    hint = 'server rejected the login; check user, password and the provider access rules';
  } else if (code === '3D000') {
    hint = 'database name does not exist';
  } else if (code === '57P03') {
    hint = 'database is still starting up';
  } else if (code === '53300') {
    hint = 'too many connections on the database; use a pooler or close other clients';
  } else if (/tenant or user not found/i.test(message)) {
    hint = 'Supabase pooler rejected the user; the pooler user must be postgres.<project-ref>';
  } else if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_HAS_EXPIRED|DEPTH_ZERO|ERR_TLS_CERT/i.test(code + ' ' + message)) {
    hint = setting.DATABASE_SSL === 'verify'
      ? 'certificate not trusted; paste the provider CA certificate into DATABASE_CA_CERT or use DATABASE_SSL=require'
      : 'unexpected certificate error';
  } else if (/does not support SSL/i.test(message)) {
    hint = 'server does not support SSL; set DATABASE_SSL=off';
  } else if (/no pg_hba\.conf entry|SSL required|requires SSL/i.test(message)) {
    hint = 'server requires SSL; set DATABASE_SSL=require';
  } else if (code === 'ENCRYPTION_KEY_MISMATCH') {
    hint = 'ENCRYPTION_KEY differs from the key this database was first used with; restore the original value';
  }

  const reason = (hint ? `${code}: ${hint}` : `${code}: ${message}`).slice(0, 220);
  return { code, message, hint, reason };
}

// ── State ─────────────────────────────────────────────────────────────
function publicState() {
  return {
    state: state.status,
    reason: state.reason,
    latencyMs: state.latencyMs,
    slow: !!state.slow,
    attempts: state.attempts,
  };
}

function setStatus(status, reason) {
  const changed = state.status !== status || state.reason !== (reason || null);
  state.status = status;
  state.reason = reason || null;
  if (changed) events.emit('state', publicState());
}

function setReady() {
  const was = state.status;
  setStatus('ready', null);
  if (was !== 'ready') log.info('Database is ready.');
  events.emit('ready');
}

function setFailing(d) {
  setStatus('failing', d.reason);
}

function logFailure(prefix, d) {
  const key = d.code + d.message;
  const now = Date.now();
  if (key === lastFailKey && now - lastFailLogAt < 60_000) return;
  lastFailKey = key;
  lastFailLogAt = now;
  log.warn(prefix, { code: d.code, message: d.message, hint: d.hint || undefined });
}

function isReady() { return state.status === 'ready'; }

// ── Query helpers ─────────────────────────────────────────────────────
function notConfigured() {
  const e = new Error('Database is not configured.');
  e.code = 'DB_NOT_CONFIGURED';
  return e;
}

function getPool() { return pool; }

function query(text, params) {
  if (!pool) return Promise.reject(notConfigured());
  return pool.query(text, params);
}

async function withTransaction(fn) {
  if (!pool) throw notConfigured();
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { broken = true; }
    throw err;
  } finally {
    client.release(broken);
  }
}

// ── Bootstrap ─────────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise(resolve => {
    const t = setTimeout(() => { wakeSleep = null; resolve(); }, ms);
    wakeSleep = () => { clearTimeout(t); wakeSleep = null; resolve(); };
  });
}

function withHardLimit(promise, ms, label) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`${label} did not finish within ${ms / 1000}s`);
      e.code = 'ETIMEDOUT';
      reject(e);
    }, ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function attemptOnce() {
  const t0 = Date.now();
  await pool.query('SELECT 1');
  const { applySchema, verifyEncryptionKey } = require('./schema');
  await applySchema();
  await verifyEncryptionKey();
  state.latencyMs = Date.now() - t0;
  state.slow = state.latencyMs > SLOW_MS;
  state.schemaReady = true;
}

async function connectLoop() {
  let delay = RETRY_FIRST_MS;
  while (!stopping) {
    state.attempts += 1;
    try {
      await withHardLimit(attemptOnce(), ATTEMPT_HARD_LIMIT_MS, 'Database bootstrap');
      setReady();
      startMonitor();
      return;
    } catch (err) {
      const d = describeError(err);
      setFailing(d);
      logFailure(`Database connection attempt ${state.attempts} failed; retrying in ${Math.round(delay / 1000)}s`, d);
      await sleep(delay);
      delay = Math.min(Math.round(delay * 1.7), RETRY_MAX_MS);
    }
  }
}

function startMonitor() {
  if (monitorTimer) return;
  let busy = false;
  monitorTimer = setInterval(async () => {
    if (stopping || busy || !pool) return;
    busy = true;
    const t0 = Date.now();
    try {
      await pool.query('SELECT 1');
      state.latencyMs = Date.now() - t0;
      state.slow = state.latencyMs > SLOW_MS;
      if (state.status !== 'ready') setReady();
    } catch (err) {
      const d = describeError(err);
      setFailing(d);
      logFailure('Database health check failed', d);
    } finally {
      busy = false;
    }
  }, MONITOR_EVERY_MS);
  if (monitorTimer.unref) monitorTimer.unref();
}

// start() returns immediately. It never throws.
function start() {
  if (!setting.DATABASE_URL) {
    setStatus('failing', 'DATABASE_URL is not set');
    log.error('DATABASE_URL is not set. The server is up, but nothing can work until it is configured.');
    return;
  }

  const target = describeTarget(setting.DATABASE_URL);
  log.registerSecret(setting.DATABASE_URL);
  if (target.password) {
    log.registerSecret(target.password);
    try { log.registerSecret(decodeURIComponent(target.password)); } catch { /* not percent-encoded */ }
  }

  try {
    pool = new Pool(buildPoolConfig());
    pool.on('error', err => {
      // An idle pooled connection died. The pool discards it and opens a new
      // one on demand, so this is informational.
      logFailure('Database pool reported an error on an idle connection', describeError(err));
    });
  } catch (err) {
    const d = describeError(err);
    setFailing(d);
    logFailure('Could not create the database pool', d);
    return;
  }

  log.info('Connecting to database in the background.', {
    host: target.host, port: target.port || 'default', ssl: setting.DATABASE_SSL, poolMax: POOL_MAX,
  });
  setStatus('connecting', null);
  connectLoop().catch(err => {
    // connectLoop handles its own errors; this is a last-resort guard.
    logFailure('Database connect loop stopped unexpectedly', describeError(err));
  });
}

async function stop() {
  stopping = true;
  if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
  if (wakeSleep) wakeSleep();
  if (!pool) return;
  const p = pool;
  pool = null;
  try {
    await Promise.race([p.end(), new Promise(r => setTimeout(r, 5_000))]);
  } catch (err) {
    log.warn('Error while closing the database pool', { message: err && err.message });
  }
}

module.exports = {
  events, start, stop, isReady, publicState, getPool, query, withTransaction,
  sanitizeConnectionString, describeTarget, buildPoolConfig, describeError,
};
