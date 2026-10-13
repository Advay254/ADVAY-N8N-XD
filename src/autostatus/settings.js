'use strict';

// Auto status settings of one connection: defaults, lenient normalisation for
// values read from the database, and strict validation for updates coming from
// the API. The hard ceilings come from the safety constants file.

const { AUTO_STATUS: A } = require('../safety/constants');
const T = require('./time');

const KEYS = ['autoView', 'autoLike', 'likeChance', 'maxDelayMinutes', 'activeStartHour', 'activeEndHour', 'timezone', 'ignore'];

function defaults() {
  return {
    autoView: false,
    autoLike: false,
    likeChance: A.likeChanceDefault,
    maxDelayMinutes: A.maxDelayDefaultMin,
    activeStartHour: A.activeStartDefault,
    activeEndHour: A.activeEndDefault,
    timezone: 'UTC',
    timezoneSet: false,      // true once a timezone was chosen (the dashboard fills in the browser's on first use)
    ignore: [],
  };
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const toInt = (v, def) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : def; };

function cleanPhone(v) {
  const digits = String(v == null ? '' : v).replace(/[\s\-().+]/g, '');
  return /^\d{7,15}$/.test(digits) ? digits : null;
}

function cleanIgnore(list) {
  const out = [];
  const seen = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    const p = cleanPhone(v);
    if (p && !seen.has(p)) { seen.add(p); out.push(p); }
    if (out.length >= A.ignoreMax) break;
  }
  return out;
}

// Lenient: anything unusable falls back to the default. Always inside the ceilings.
function normalize(raw) {
  const d = defaults();
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d };
  if (typeof raw.autoView === 'boolean') out.autoView = raw.autoView;
  if (typeof raw.autoLike === 'boolean') out.autoLike = raw.autoLike;
  out.likeChance = clamp(toInt(raw.likeChance, d.likeChance), 0, A.likeChanceMax);
  out.maxDelayMinutes = clamp(toInt(raw.maxDelayMinutes, d.maxDelayMinutes), A.maxDelayMinMin, A.maxDelayMaxMin);
  const s = toInt(raw.activeStartHour, d.activeStartHour);
  const e = toInt(raw.activeEndHour, d.activeEndHour);
  if (s >= 0 && s <= 23 && e >= 1 && e <= 24 && s !== e && T.windowHours(s, e) >= A.minWindowHours) {
    out.activeStartHour = s; out.activeEndHour = e;
  }
  if (T.isValidTimezone(raw.timezone)) out.timezone = raw.timezone;
  out.timezoneSet = raw.timezoneSet === true && T.isValidTimezone(raw.timezone);
  out.ignore = cleanIgnore(raw.ignore);
  return out;
}

// Strict: unknown keys, wrong types and values outside the ceilings are rejected.
// `V` is the validation helper module (src/validate.js). Returns the new full settings.
function validateUpdate(V, body, current) {
  if (!V.isPlainObject(body)) throw new V.ValidationError('The request body must be an object.');
  for (const k of Object.keys(body)) {
    if (!KEYS.includes(k)) throw new V.ValidationError(`Unknown setting \`${k}\`. Allowed: ${KEYS.join(', ')}.`);
  }
  const out = { ...normalize(current) };
  const strictBool = (v, name) => {
    if (typeof v !== 'boolean') throw new V.ValidationError(`\`${name}\` must be true or false.`);
    return v;
  };
  if (body.autoView !== undefined) out.autoView = strictBool(body.autoView, 'autoView');
  if (body.autoLike !== undefined) out.autoLike = strictBool(body.autoLike, 'autoLike');
  if (body.likeChance !== undefined) out.likeChance = V.int(body.likeChance, 'likeChance', { min: 0, max: A.likeChanceMax });
  if (body.maxDelayMinutes !== undefined) {
    out.maxDelayMinutes = V.int(body.maxDelayMinutes, 'maxDelayMinutes', { min: A.maxDelayMinMin, max: A.maxDelayMaxMin });
  }
  if (body.activeStartHour !== undefined) out.activeStartHour = V.int(body.activeStartHour, 'activeStartHour', { min: 0, max: 23 });
  if (body.activeEndHour !== undefined) out.activeEndHour = V.int(body.activeEndHour, 'activeEndHour', { min: 1, max: 24 });
  if (out.activeStartHour === out.activeEndHour || T.windowHours(out.activeStartHour, out.activeEndHour) < A.minWindowHours) {
    throw new V.ValidationError(`The active hours must cover at least ${A.minWindowHours} hours.`);
  }
  if (body.timezone !== undefined) {
    const tz = V.line(body.timezone, 'timezone', { max: 64 }).trim();
    if (!T.isValidTimezone(tz)) throw new V.ValidationError('`timezone` is not a valid timezone name, for example Africa/Nairobi.');
    out.timezone = tz;
    out.timezoneSet = true;
  }
  if (body.ignore !== undefined) {
    let list = body.ignore;
    if (typeof list === 'string') list = list.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
    list = V.array(list, 'ignore', { min: 0, max: A.ignoreMax });
    out.ignore = [];
    const seen = new Set();
    for (const [i, v] of list.entries()) {
      const p = cleanPhone(typeof v === 'number' ? String(v) : v);
      if (!p) throw new V.ValidationError(`\`ignore[${i}]\` must be a phone number of 7 to 15 digits, with the country code.`);
      if (!seen.has(p)) { seen.add(p); out.ignore.push(p); }
    }
  }
  return out;
}

function ceilings() {
  return {
    likeChanceMax: A.likeChanceMax,
    shortestDelayMinutes: A.minDelayMs / 60_000,
    longestDelayMinMinutes: A.maxDelayMinMin,
    longestDelayMaxMinutes: A.maxDelayMaxMin,
    viewsPerDay: A.viewsPerDay,
    viewsPerHour: A.viewsPerHour,
    likesPerDay: A.likesPerDay,
    minConnectionAgeDays: A.minConnectionAgeMs / 86_400_000,
  };
}

module.exports = { defaults, normalize, validateUpdate, cleanIgnore, cleanPhone, ceilings, KEYS };
