'use strict';

// Strict input validation. Every route validates the type, length and format
// of every value it uses. Failures throw ValidationError, whose message is
// written for the caller and is safe to return.

const { normalizeJid } = require('./utils');

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.expose = true;
  }
}

// Control characters (except tab, CR, LF), DEL, and the Unicode line/paragraph
// separators and bidirectional overrides that can be used to spoof or split text.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0085\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// req.body is not guaranteed to be an object (a client may send a bare array,
// string or nothing). Always work from this.
function bodyOf(req) {
  return isPlainObject(req.body) ? req.body : {};
}

function text(value, name, { min = 1, max = 4096, required = true, multiline = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError(`\`${name}\` is required.`);
    return undefined;
  }
  if (typeof value !== 'string') throw new ValidationError(`\`${name}\` must be a string.`);
  let s = value.replace(CONTROL_CHARS, '');
  if (!multiline) s = s.replace(/[\r\n\t]+/g, ' ');
  if (s.length > max) throw new ValidationError(`\`${name}\` must be at most ${max} characters.`);
  if (required && s.trim().length < min) throw new ValidationError(`\`${name}\` is required.`);
  return s;
}

function line(value, name, opts = {}) {
  return text(value, name, { ...opts, multiline: false });
}

function messageId(value, name = 'messageId') {
  const s = text(value, name, { max: 128, multiline: false });
  if (!/^[A-Za-z0-9_.\-]{1,128}$/.test(s)) throw new ValidationError(`\`${name}\` has an invalid format.`);
  return s;
}

const JID_PATTERN = /^[A-Za-z0-9._:\-]{1,64}@(s\.whatsapp\.net|g\.us|lid|broadcast|newsletter)$/;

// A phone number (international format) or a full JID.
function jid(value, name = 'to') {
  const s = text(value, name, { max: 80, multiline: false }).trim();
  if (s.includes('@')) {
    if (!JID_PATTERN.test(s)) throw new ValidationError(`\`${name}\` is not a valid WhatsApp ID.`);
    return s;
  }
  try { return normalizeJid(s); }
  catch (e) { throw new ValidationError(e.message); }
}

function groupId(value, name = 'groupId') {
  const s = text(value, name, { max: 64, multiline: false }).trim();
  const id = s.endsWith('@g.us') ? s.slice(0, -5) : s;
  if (!/^[0-9\-]{5,48}$/.test(id)) throw new ValidationError(`\`${name}\` is not a valid group ID.`);
  return `${id}@g.us`;
}

function phone(value, name = 'phone') {
  const s = text(value, name, { max: 32, multiline: false });
  const digits = s.replace(/[\s\-().+]/g, '');
  if (!/^\d{7,15}$/.test(digits)) throw new ValidationError(`\`${name}\` must be 7 to 15 digits, with the country code.`);
  return digits;
}

function bool(value, name, def = false) {
  if (value === undefined || value === null || value === '') return def;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  throw new ValidationError(`\`${name}\` must be true or false.`);
}

function int(value, name, { min = 0, max = 2 ** 31 - 1, def } = {}) {
  if (value === undefined || value === null || value === '') {
    if (def !== undefined) return def;
    throw new ValidationError(`\`${name}\` is required.`);
  }
  if (typeof value === 'object') throw new ValidationError(`\`${name}\` must be a whole number.`);
  const n = Number(value);
  if (!Number.isInteger(n)) throw new ValidationError(`\`${name}\` must be a whole number.`);
  if (n < min || n > max) throw new ValidationError(`\`${name}\` must be between ${min} and ${max}.`);
  return n;
}

function float(value, name, { min, max }) {
  if (value === undefined || value === null || value === '' || typeof value === 'object') {
    throw new ValidationError(`\`${name}\` is required.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new ValidationError(`\`${name}\` must be a number.`);
  if (n < min || n > max) throw new ValidationError(`\`${name}\` must be between ${min} and ${max}.`);
  return n;
}

function oneOf(value, name, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new ValidationError(`\`${name}\` must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function array(value, name, { min = 1, max = 100, item } = {}) {
  if (!Array.isArray(value)) throw new ValidationError(`\`${name}\` must be an array.`);
  if (value.length < min) throw new ValidationError(`\`${name}\` needs at least ${min} item(s).`);
  if (value.length > max) throw new ValidationError(`\`${name}\` can have at most ${max} items.`);
  return item ? value.map((v, i) => item(v, `${name}[${i}]`)) : value;
}

function hexColor(value, name, def) {
  if (value === undefined || value === null || value === '') return def;
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw new ValidationError(`\`${name}\` must be a colour like #075E54.`);
  }
  return value;
}

// Reactions: one emoji (possibly a multi-part sequence). Empty removes a reaction.
function emoji(value, name = 'emoji', { allowEmpty = false } = {}) {
  if (value === '' && allowEmpty) return '';
  const s = text(value, name, { max: 16, multiline: false });
  return s;
}

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+\-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+\-]{0,126}$/i;
function mimetype(value, name = 'mimetype') {
  if (value === undefined || value === null || value === '') return undefined;
  const s = text(value, name, { max: 255, multiline: false }).split(';')[0].trim();
  if (!MIME_PATTERN.test(s)) throw new ValidationError(`\`${name}\` is not a valid MIME type.`);
  return s;
}

// A file name that is safe to put in a protocol field or a header: no path
// separators, no control characters.
function fileName(value, name = 'filename', def = 'file') {
  if (value === undefined || value === null || value === '') return def;
  const s = text(value, name, { max: 255, multiline: false });
  const cleaned = s.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return cleaned || def;
}

// vCard values: strip anything that could end the field or start a new one,
// then escape the characters vCard treats as separators.
function vcardValue(value, name, max = 100) {
  const s = text(value, name, { max, multiline: false });
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').trim();
}

module.exports = {
  ValidationError, isPlainObject, bodyOf, CONTROL_CHARS,
  text, line, messageId, jid, groupId, phone, bool, int, float, oneOf, array,
  hexColor, emoji, mimetype, fileName, vcardValue,
};
