'use strict';

// Human takeover settings of one connection: defaults, lenient normalisation
// for values read from the database, and strict validation for updates coming
// from the API. The hard ceilings come from the safety constants file.
//
// Takeover is OFF by default. The human-only list is configuration: it stays
// until removed and works even while takeover is off.

const { TAKEOVER: T } = require('../safety/constants');

const KEYS = ['enabled', 'pauseMinutes', 'humanOnly'];

function defaults() {
  return { enabled: false, pauseMinutes: T.pauseDefaultMin, humanOnly: [] };
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const toInt = (v, def) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : def; };

function cleanPhone(v) {
  const digits = String(v == null ? '' : v).replace(/[\s\-().+]/g, '');
  return /^\d{7,15}$/.test(digits) ? digits : null;
}

function cleanList(list) {
  const out = [];
  const seen = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    const p = cleanPhone(v);
    if (p && !seen.has(p)) { seen.add(p); out.push(p); }
    if (out.length >= T.humanOnlyMax) break;
  }
  return out;
}

// Lenient: anything unusable falls back to the default. Always inside the ceilings.
function normalize(raw) {
  const d = defaults();
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d };
  if (raw.enabled === true) out.enabled = true;
  out.pauseMinutes = clamp(toInt(raw.pauseMinutes, d.pauseMinutes), T.pauseMinMin, T.pauseMaxMin);
  out.humanOnly = cleanList(raw.humanOnly);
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
  if (body.pauseMinutes !== undefined) out.pauseMinutes = V.int(body.pauseMinutes, 'pauseMinutes', { min: T.pauseMinMin, max: T.pauseMaxMin });
  if (body.humanOnly !== undefined) {
    let list = body.humanOnly;
    if (typeof list === 'string') list = list.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
    list = V.array(list, 'humanOnly', { min: 0, max: T.humanOnlyMax });
    out.humanOnly = [];
    const seen = new Set();
    for (const [i, v] of list.entries()) {
      const p = cleanPhone(typeof v === 'number' ? String(v) : v);
      if (!p) throw new V.ValidationError(`\`humanOnly[${i}]\` must be a phone number of 7 to 15 digits, with the country code.`);
      if (!seen.has(p)) { seen.add(p); out.humanOnly.push(p); }
    }
  }
  return out;
}

function ceilings() {
  return {
    pauseMinutesMin: T.pauseMinMin,
    pauseMinutesMax: T.pauseMaxMin,
    humanOnlyMax: T.humanOnlyMax,
  };
}

module.exports = { defaults, normalize, validateUpdate, cleanPhone, cleanList, ceilings, KEYS };
