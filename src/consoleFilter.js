'use strict';

// Keeps Signal session material out of the logs.
//
// The Signal library underneath Baileys writes straight to the console, not through
// this application's logger. Its messages print whole session objects, which carry
// ephemeral private keys and root keys ("Closing session: SessionEntry { ... }").
// This filter wraps console.log, console.info, console.warn and console.error and
// drops those calls. Everything else, including this application's own log lines,
// passes through unchanged.
//
// A call is dropped when
//   - its first argument is one of the known Signal library messages, or
//   - any argument is a session object (a SessionEntry or SessionRecord, or an
//     object that has the fields of one, even when nested inside another object).
//
// With LOG_LEVEL=debug a dropped call leaves a one-line note with no key bytes.

const KNOWN = [
  'Closing session:',
  'Opening session:',
  'Removing old closed session:',
  'Migrating session to:',
  'Session already closed',
  'Session already open',
  'Decrypted message with closed session.',
  'Failed to decrypt message with any known session',
  'Closing open session in favor of incoming prekey bundle',
  'V1 session storage migration error',
];

const SESSION_FIELDS = ['_chains', 'currentRatchet', 'indexInfo', 'pendingPreKey', '_sessions', 'ephemeralKeyPair', 'rootKey', 'lastRemoteEphemeralKey'];
const SESSION_CLASSES = new Set(['SessionEntry', 'SessionRecord']);

function sessionLike(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 3) return false;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return false;
  const name = v.constructor && v.constructor.name;
  if (SESSION_CLASSES.has(name)) return true;
  let keys;
  try { keys = Object.keys(v); } catch { return false; }
  if (keys.some(k => SESSION_FIELDS.includes(k))) return true;
  if (Array.isArray(v) && v.length > 20) return false;
  for (const k of keys) {
    let child;
    try { child = v[k]; } catch { continue; }
    if (sessionLike(child, depth + 1)) return true;
  }
  return false;
}

function isKnownMessage(first) {
  if (typeof first !== 'string') return false;
  return KNOWN.some(k => first.startsWith(k));
}

// Returns a short safe description when the call must be dropped, else null.
function verdict(args) {
  if (isKnownMessage(args[0])) return String(args[0]).split('\n')[0].slice(0, 80);
  for (const a of args) if (sessionLike(a)) return typeof args[0] === 'string' ? String(args[0]).slice(0, 80) : 'session object';
  return null;
}

const METHODS = ['log', 'info', 'warn', 'error'];
let installed = null;

function install(target = console, opts = {}) {
  if (installed && installed.target === target) return installed;
  const debug = opts.debug !== undefined ? !!opts.debug : String(process.env.LOG_LEVEL || '').toLowerCase() === 'debug';
  const original = {};
  for (const m of METHODS) original[m] = target[m];
  const state = { target, original, dropped: 0 };
  for (const m of METHODS) {
    const orig = original[m];
    target[m] = function (...args) {
      let why = null;
      try { why = verdict(args); } catch { why = null; }
      if (why === null) return orig.apply(this, args);
      state.dropped += 1;
      if (debug) return original.log.call(target, `[signal] ${why} (session details withheld)`);
      return undefined;
    };
  }
  installed = state;
  return state;
}

function uninstall() {
  if (!installed) return;
  for (const m of METHODS) installed.target[m] = installed.original[m];
  installed = null;
}

module.exports = { install, uninstall, verdict, sessionLike, KNOWN };
