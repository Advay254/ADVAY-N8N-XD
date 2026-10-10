'use strict';

// Minimal leveled logger. Default level is "warn"; set LOG_LEVEL=debug to see
// everything. Output is plain text with no emoji. Any value registered with
// registerSecret() is masked wherever it appears in a log line, as a second
// line of defence on top of never passing secrets to the logger at all.

const setting = require('../setting');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[setting.LOG_LEVEL] || LEVELS.warn;

const secrets = new Set();

function registerSecret(value) {
  const v = String(value || '');
  if (v.length >= 6) secrets.add(v);
}

function scrub(text) {
  let out = String(text);
  // Credentials embedded in any URL-looking string: scheme://user:pass@host
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');
  for (const s of secrets) {
    if (out.includes(s)) out = out.split(s).join('[redacted]');
  }
  return out;
}

function fmtMeta(meta) {
  if (!meta) return '';
  try { return ' ' + JSON.stringify(meta); } catch { return ''; }
}

function emit(level, msg, meta) {
  if (LEVELS[level] < threshold) return;
  const line = scrub(`${new Date().toISOString()} ${level.toUpperCase()} ${msg}${fmtMeta(meta)}`);
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

module.exports = {
  debug: (m, meta) => emit('debug', m, meta),
  info:  (m, meta) => emit('info',  m, meta),
  warn:  (m, meta) => emit('warn',  m, meta),
  error: (m, meta) => emit('error', m, meta),
  registerSecret,
  scrub,
  isDebug: () => threshold <= LEVELS.debug,
};
