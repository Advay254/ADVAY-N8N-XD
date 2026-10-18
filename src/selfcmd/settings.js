'use strict';

// Self-chat command settings of one connection. OFF by default. The marker is
// the short text every command starts with (default "!!").

const { SELFCMD: K } = require('../safety/constants');

const KEYS = ['enabled', 'marker'];

function defaults() { return { enabled: false, marker: K.markerDefault }; }

// Why a marker is not allowed, or null. 2 to 12 characters, no spaces, and not
// purely letters or digits, so an ordinary word or number never triggers a command
// and a normal note that starts with one "!" is never read as one.
function markerProblem(m) {
  if (typeof m !== 'string') return 'The marker must be text.';
  if (m.length < K.markerMin || m.length > K.markerMax) return `The marker must be ${K.markerMin} to ${K.markerMax} characters long. A single character is not allowed.`;
  if (/\s/.test(m)) return 'The marker cannot contain spaces.';
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(m)) return 'The marker cannot contain control or invisible characters.';
  if (/^[\p{L}\p{N}]+$/u.test(m)) return 'The marker cannot be only letters or digits. Include a symbol, for example !! or ##.';
  return null;
}

// Lenient: anything unusable falls back to the default.
function normalize(raw) {
  const d = defaults();
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d };
  if (raw.enabled === true) out.enabled = true;
  if (typeof raw.marker === 'string' && !markerProblem(raw.marker)) out.marker = raw.marker;
  return out;
}

// Strict, for updates from the API. Returns the new full settings.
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
  if (body.marker !== undefined) {
    const p = markerProblem(body.marker);
    if (p) throw new V.ValidationError(`\`marker\`: ${p}`);
    out.marker = body.marker;
  }
  return out;
}

function ceilings() {
  return { markerMinLength: K.markerMin, markerMaxLength: K.markerMax, commandsPerHour: K.commandsPerHour, repliesPerDay: K.repliesPerDay };
}

module.exports = { defaults, normalize, validateUpdate, markerProblem, ceilings, KEYS };
