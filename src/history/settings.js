'use strict';

// Chat history settings of one connection. One switch, OFF by default: until it
// is switched on, nothing is stored for the connection. The hard limits (12
// messages per chat, 25 hours, 2000 characters) are constants that no setting
// can raise (src/safety/constants.js).

const { HISTORY: H } = require('../safety/constants');

const KEYS = ['enabled'];

function defaults() { return { enabled: false }; }

// Lenient: anything unusable is OFF.
function normalize(raw) {
  return { enabled: !!(raw && typeof raw === 'object' && raw.enabled === true) };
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
  return out;
}

function ceilings() {
  return { maxMessagesPerChat: H.maxPerChat, maxAgeHours: H.maxAgeMs / 3_600_000, maxTextCharacters: H.maxTextChars };
}

module.exports = { defaults, normalize, validateUpdate, ceilings, KEYS };
