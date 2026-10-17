'use strict';

// Message batching settings of one connection: defaults, lenient normalisation
// for values read from the database, and strict validation for updates coming
// from the API. The hard ceilings come from the safety constants file.
//
// Times are stored and exposed in whole seconds. Batching is OFF by default.

const { BATCHING: B } = require('../safety/constants');

const KEYS = ['enabled', 'quietSeconds', 'maxHoldSeconds'];

const QUIET_MIN = B.quietMinMs / 1000;
const QUIET_MAX = B.quietMaxMs / 1000;
const HOLD_MIN  = B.holdMinMs / 1000;
const HOLD_MAX  = B.holdMaxMs / 1000;

function defaults() {
  return {
    enabled: false,
    quietSeconds: B.quietDefaultMs / 1000,
    maxHoldSeconds: B.holdDefaultMs / 1000,
  };
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const toInt = (v, def) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : def; };

// Lenient: anything unusable falls back to the default. Always inside the
// ceilings, and the maximum hold is never lower than the quiet time.
function normalize(raw) {
  const d = defaults();
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d };
  if (raw.enabled === true) out.enabled = true;
  out.quietSeconds = clamp(toInt(raw.quietSeconds, d.quietSeconds), QUIET_MIN, QUIET_MAX);
  out.maxHoldSeconds = clamp(toInt(raw.maxHoldSeconds, d.maxHoldSeconds), HOLD_MIN, HOLD_MAX);
  if (out.maxHoldSeconds < out.quietSeconds) out.maxHoldSeconds = out.quietSeconds;
  return out;
}

// Strict: unknown keys, wrong types and values outside the ceilings are
// rejected. `V` is the validation helper module (src/validate.js). Returns the
// new full settings.
function validateUpdate(V, body, current) {
  if (!V.isPlainObject(body)) throw new V.ValidationError('The request body must be an object.');
  for (const k of Object.keys(body)) {
    if (!KEYS.includes(k)) throw new V.ValidationError(`Unknown setting \`${k}\`. Allowed: ${KEYS.join(', ')}.`);
  }
  const out = { ...normalize(current) };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw new V.ValidationError('`enabled` must be true or false.');
    out.enabled = body.enabled;
  }
  if (body.quietSeconds !== undefined) out.quietSeconds = V.int(body.quietSeconds, 'quietSeconds', { min: QUIET_MIN, max: QUIET_MAX });
  if (body.maxHoldSeconds !== undefined) out.maxHoldSeconds = V.int(body.maxHoldSeconds, 'maxHoldSeconds', { min: HOLD_MIN, max: HOLD_MAX });
  if (out.maxHoldSeconds < out.quietSeconds) {
    throw new V.ValidationError('`maxHoldSeconds` cannot be lower than `quietSeconds`.');
  }
  return out;
}

function ceilings() {
  return {
    quietSecondsMin: QUIET_MIN,
    quietSecondsMax: QUIET_MAX,
    maxHoldSecondsMin: HOLD_MIN,
    maxHoldSecondsMax: HOLD_MAX,
    maxMessages: B.maxMessages,
    maxCharacters: B.maxChars,
  };
}

module.exports = { defaults, normalize, validateUpdate, ceilings, KEYS };
