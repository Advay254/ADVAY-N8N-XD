'use strict';

// Messages this gateway sent, kept so a recipient's retry request can be answered.
//
// When a recipient device cannot decrypt a message it sends a retry request. Baileys
// answers it only if getMessage returns the original content; without it the retry
// cannot be completed, and Baileys still builds a fresh Signal session first, so every
// retry replaces the session and sends nothing. That is what keeps "Waiting for this
// message" on the recipient's phone. This module holds the sent content for that.
//
// What is kept: the message content as Baileys built it (for media that is the
// references and keys, never the file bytes; a message that carries a large buffer is
// not kept at all). It is memory only, bounded per chat and in total, and nothing is
// kept longer than 25 hours (see src/retention.js).
//
// Also here: two small counters per connection for the last 25 hours, retry requests
// received and retry requests that could not be answered, shown in the Overview tab.

const store = require('./store');
const jids  = require('./jids');
const log   = require('./log');
const { EVENT_RETENTION_MS } = require('./safety/constants');

const MAX_PER_CHAT  = 50;
const MAX_CHATS     = 200;
const MAX_TOTAL     = 3_000;
const MAX_EVENTS    = 5_000;          // counter entries kept per connection
const MAX_BUFFER    = 64 * 1024;      // a buffer larger than this is media, never stored
const PENDING_MS    = 60_000;         // a retry request is "current" for this long
const WARN_EVERY_MS = 60_000;         // one warn line per connection per minute at most

const states = new Map();   // connection id -> state

function st(connId) {
  let s = states.get(connId);
  if (!s) {
    s = { chats: new Map(), byId: new Map(), retries: [], unanswered: [], pending: new Map(), warnedAt: 0, missed: 0 };
    states.set(connId, s);
  }
  return s;
}

// True when the content holds a buffer too big to be anything but file bytes.
function hasBigBuffer(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 6) return false;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v.length > MAX_BUFFER;
  for (const k of Object.keys(v)) {
    let child;
    try { child = v[k]; } catch { continue; }
    if (hasBigBuffer(child, depth + 1)) return true;
  }
  return false;
}

// msg: a WAMessage ({ key: { id, remoteJid, fromMe }, message }). Returns true when kept.
function noteSent(connId, msg, at) {
  try {
    if (!msg || !msg.key || !msg.key.id || !msg.message || typeof msg.message !== 'object') return false;
    if (hasBigBuffer(msg.message)) return false;
    const s = st(connId);
    const id = msg.key.id;
    const chat = jids.bare(msg.key.remoteJid || '') || 'unknown';
    const now = at || Date.now();
    const existing = s.byId.get(id);
    if (existing) { existing.message = msg.message; existing.at = now; return true; }

    const entry = { id, chat, message: msg.message, at: now };
    let list = s.chats.get(chat);
    if (!list) list = new Map();
    list.set(id, entry);
    s.chats.delete(chat); s.chats.set(chat, list);   // most recently used last
    s.byId.set(id, entry);

    while (list.size > MAX_PER_CHAT) drop(s, chat, list, list.keys().next().value);
    while (s.byId.size > MAX_TOTAL || s.chats.size > MAX_CHATS) {
      const oldestChat = s.chats.keys().next().value;
      if (oldestChat === undefined) break;
      const l = s.chats.get(oldestChat);
      if (oldestChat === chat && s.chats.size === 1) break;
      for (const k of Array.from(l.keys())) drop(s, oldestChat, l, k);
    }
    return true;
  } catch (err) {
    log.debug('Could not keep a sent message for retries.', { message: err && err.message });
    return false;
  }
}

function drop(s, chat, list, id) {
  list.delete(id);
  s.byId.delete(id);
  if (!list.size) s.chats.delete(chat);
}

// The stored content of a sent message, or undefined. Messages are matched by id, which
// is unique per message, so the phone number form and the lid form of a chat both find
// it, whichever form WhatsApp names in the retry request.
function getSent(connId, key, now = Date.now()) {
  const s = states.get(connId);
  if (!s || !key || !key.id) return undefined;
  const e = s.byId.get(key.id);
  if (!e) return undefined;
  if (now - e.at > EVENT_RETENTION_MS) return undefined;
  return e.message;
}

// What getMessage hands to Baileys: a message received earlier, else one we sent.
function lookup(connId, key) {
  if (!key || !key.id) return undefined;
  let jid = '';
  try { jid = jids.bare(key.remoteJid || ''); } catch { jid = ''; }
  const received = jid ? store.getMessage(jid, key.id, connId) : null;
  if (received && received.message) return received.message;
  const sent = getSent(connId, key);
  if (sent) return sent;
  noteMissing(connId, key);
  return undefined;
}

// Baileys asked for a message that is not stored. Counted when it was a retry request,
// and logged (no content, id and chat only) at most once a minute per connection.
function noteMissing(connId, key, now = Date.now()) {
  const s = st(connId);
  const t = s.pending.get(key.id);
  if (t !== undefined && now - t <= PENDING_MS) {
    s.pending.delete(key.id);
    push(s.unanswered, now);
  }
  s.missed += 1;
  if (now - s.warnedAt >= WARN_EVERY_MS) {
    s.warnedAt = now;
    log.warn('A message that WhatsApp asked for is not stored, so it cannot be sent again.', { id: key.id, chat: key.remoteJid || null, missedSinceStart: s.missed });
  }
}

function push(arr, at) {
  arr.push(at);
  if (arr.length > MAX_EVENTS) arr.splice(0, arr.length - MAX_EVENTS);
}

// A retry receipt arrived from a recipient. ids: the message ids it names.
function noteRetryRequest(connId, ids, now = Date.now()) {
  const s = st(connId);
  push(s.retries, now);
  for (const id of ids || []) if (id) s.pending.set(id, now);
  if (s.pending.size > 500) for (const [k, t] of s.pending) { if (now - t > PENDING_MS) s.pending.delete(k); }
}

// Listens for retry receipts on the socket's frame stream. Baileys handles them itself;
// this only counts.
function attach(connId, sock) {
  try {
    if (!sock || !sock.ws || typeof sock.ws.on !== 'function') return false;
    sock.ws.on('CB:receipt,type:retry', (node) => {
      try {
        const ids = [node && node.attrs && node.attrs.id];
        const kids = node && Array.isArray(node.content) && node.content[0] && Array.isArray(node.content[0].content) ? node.content[0].content : [];
        for (const c of kids) if (c && c.tag === 'item' && c.attrs) ids.push(c.attrs.id);
        noteRetryRequest(connId, ids);
      } catch { /* counting never breaks anything */ }
    });
    return true;
  } catch { return false; }
}

function describe(connId, now = Date.now()) {
  const s = states.get(connId);
  const cutoff = now - EVENT_RETENTION_MS;
  const n = (a) => (a ? a.filter(t => t >= cutoff).length : 0);
  return {
    windowHours: EVENT_RETENTION_MS / 3600000,
    retriesReceived: s ? n(s.retries) : 0,
    retriesUnanswered: s ? n(s.unanswered) : 0,
    sentMessagesKept: s ? s.byId.size : 0,
  };
}

function sweep(now = Date.now()) {
  const cutoff = now - EVENT_RETENTION_MS;
  let removed = 0;
  for (const [connId, s] of Array.from(states.entries())) {
    for (const [chat, list] of Array.from(s.chats.entries())) {
      for (const [id, e] of Array.from(list.entries())) if (e.at < cutoff) { drop(s, chat, list, id); removed++; }
    }
    for (const k of ['retries', 'unanswered']) { const b = s[k].length; s[k] = s[k].filter(t => t >= cutoff); removed += b - s[k].length; }
    for (const [id, t] of Array.from(s.pending.entries())) if (now - t > PENDING_MS) { s.pending.delete(id); removed++; }
    if (!s.byId.size && !s.retries.length && !s.unanswered.length && !s.pending.size) states.delete(connId);
  }
  return removed;
}

function drop_(connId) { states.delete(connId); }

module.exports = { noteSent, getSent, lookup, noteMissing, noteRetryRequest, attach, describe, sweep, drop: drop_, hasBigBuffer, _internals: { states, MAX_PER_CHAT, MAX_CHATS, MAX_TOTAL, MAX_BUFFER } };
