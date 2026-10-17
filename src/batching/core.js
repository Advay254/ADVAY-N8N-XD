'use strict';

// The batching engine, with no dependencies on the rest of the gateway. The
// clock, the timers and the delivery function are passed in, so the rules can
// be tested with a controllable clock. src/batching/index.js wires the real
// ones.
//
// One batch per chat. The first text message starts it. Every new message
// restarts the quiet timer, but a batch is delivered no later than the maximum
// hold after its first message. Batches live in memory only.

const { BATCHING: B } = require('../safety/constants');

// An unfinished ending: a comma, colon, semicolon, an ellipsis, or a word that
// usually continues the sentence.
const UNFINISHED = /(?:[,:;…]|\.{2,}|(?:^|\s)(?:and|but|or|so|because))$/i;
// A finished ending: a full stop, question mark or exclamation mark, possibly
// followed by a closing quote or bracket.
const FINISHED = /[.?!]["'”’)\]]*$/;

// How long to wait after a message with this text, before the maximum hold is
// applied. `quietMs` is the connection's quiet time.
function waitFor(text, quietMs) {
  const t = String(text == null ? '' : text).trim();
  if (UNFINISHED.test(t)) return Math.round(quietMs * B.unfinishedFactor);
  if (FINISHED.test(t)) return Math.max(B.finishedMinMs, Math.round(quietMs * B.finishedFactor));
  return quietMs;
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// opts:
//   settingsOf(connId) -> { enabled, quietSeconds, maxHoldSeconds }
//   deliver(connId, data, meta)   called once per delivered batch
//   now(), setTimer(fn, ms), clearTimer(handle)   default to the real ones
function createBatcher(opts) {
  const o = opts || {};
  const now = o.now || Date.now;
  const setTimer = o.setTimer || setTimeout;
  const clearTimer = o.clearTimer || clearTimeout;
  const settingsOf = o.settingsOf;
  const deliver = o.deliver;

  const batches = new Map();   // "connId|chat" -> batch
  const keyOf = (connId, chat) => `${connId}|${chat}`;

  function limitsFor(connId) {
    const s = settingsOf(connId) || {};
    const quietMs = clamp(Math.round(Number(s.quietSeconds) * 1000) || B.quietDefaultMs, B.quietMinMs, B.quietMaxMs);
    const holdMs = clamp(Math.round(Number(s.maxHoldSeconds) * 1000) || B.holdDefaultMs, B.holdMinMs, B.holdMaxMs);
    return { quietMs, holdMs: Math.max(holdMs, quietMs) };
  }

  function stop(b) {
    if (b.timer) { clearTimer(b.timer); b.timer = null; }
  }

  function buildEvent(b) {
    const last = b.items[b.items.length - 1];
    const data = { ...last.payload, text: b.items.map(i => i.text).join('\n') };
    // The quoted message of the last message that quoted one.
    for (let i = b.items.length - 1; i >= 0; i--) {
      if (b.items[i].quotedId) { data.quotedMessageId = b.items[i].quotedId; break; }
    }
    const waitedMs = Math.max(0, now() - b.startedAt);
    data.batch = {
      count: b.items.length,
      firstTimestamp: b.items[0].timestamp,
      lastTimestamp: last.timestamp,
      waitedMs,
      items: b.items.map(i => (i.quotedId
        ? { id: i.id, text: i.text, timestamp: i.timestamp, quotedId: i.quotedId }
        : { id: i.id, text: i.text, timestamp: i.timestamp })),
    };
    return { data, meta: { count: b.items.length, waitedMs } };
  }

  // Delivers the batch of one chat now. Returns true when something was delivered.
  function flushKey(key, reason) {
    const b = batches.get(key);
    if (!b) return false;
    batches.delete(key);
    stop(b);
    if (!b.items.length) return false;
    const { data, meta } = buildEvent(b);
    try { deliver(b.connId, data, { ...meta, reason: reason || 'quiet' }); }
    catch { /* a failing delivery must never break message handling */ }
    return true;
  }

  // Adds one plain text message of a direct chat. `item` is
  // { id, text, timestamp, quotedId?, payload } where payload is the complete
  // message.received data of that message.
  function add(connId, chat, item) {
    const key = keyOf(connId, chat);
    const { quietMs, holdMs } = limitsFor(connId);
    let b = batches.get(key);
    if (!b) {
      b = { connId, chat, items: [], chars: 0, startedAt: now(), timer: null };
      batches.set(key, b);
    }
    const text = String(item.text == null ? '' : item.text);
    b.items.push({ id: item.id, text, timestamp: item.timestamp, quotedId: item.quotedId || null, payload: item.payload });
    b.chars += text.length;
    if (b.items.length >= B.maxMessages || b.chars >= B.maxChars) { flushKey(key, 'limit'); return; }

    const left = holdMs - (now() - b.startedAt);
    if (left <= 0) { flushKey(key, 'max hold'); return; }
    const wait = waitFor(text, quietMs);
    stop(b);
    const capped = wait >= left;
    b.timer = setTimer(() => flushKey(key, capped ? 'max hold' : 'quiet'), Math.max(0, Math.min(wait, left)));
    if (b.timer && b.timer.unref) b.timer.unref();
  }

  function flushChat(connId, chat, reason) { return flushKey(keyOf(connId, chat), reason); }

  function flushConnection(connId, reason) {
    let n = 0;
    for (const [key, b] of Array.from(batches)) if (b.connId === connId && flushKey(key, reason)) n++;
    return n;
  }

  // Everything pending, at once. Used on a termination signal.
  function flushAll(reason) {
    let n = 0;
    for (const key of Array.from(batches.keys())) if (flushKey(key, reason || 'shutdown')) n++;
    return n;
  }

  // Throws away the pending batch of ONE chat without delivering it.
  function discardChat(connId, chat) {
    const key = keyOf(connId, chat);
    const b = batches.get(key);
    if (!b) return false;
    batches.delete(key);
    stop(b);
    return true;
  }

  // Throws away every pending batch of a connection (removed or disconnected for good).
  function drop(connId) {
    let n = 0;
    for (const [key, b] of Array.from(batches)) {
      if (b.connId === connId) { batches.delete(key); stop(b); n++; }
    }
    return n;
  }

  function findItem(connId, chat, id) {
    const direct = batches.get(keyOf(connId, chat));
    if (direct && direct.items.some(i => i.id === id)) return direct;
    for (const b of batches.values()) {
      if (b.connId === connId && b.items.some(i => i.id === id)) return b;
    }
    return null;
  }

  // A message that was deleted before its batch was delivered is removed from
  // it. An empty batch is dropped.
  function onDeleted(connId, chat, id) {
    const b = findItem(connId, chat, id);
    if (!b) return false;
    b.items = b.items.filter(i => i.id !== id);
    b.chars = b.items.reduce((n, i) => n + i.text.length, 0);
    if (!b.items.length) { batches.delete(keyOf(b.connId, b.chat)); stop(b); }
    return true;
  }

  // A message that was edited before its batch was delivered uses the new text.
  function onEdited(connId, chat, id, newText) {
    const text = String(newText == null ? '' : newText);
    if (!text) return false;
    const b = findItem(connId, chat, id);
    if (!b) return false;
    const item = b.items.find(i => i.id === id);
    item.text = text;
    b.chars = b.items.reduce((n, i) => n + i.text.length, 0);
    return true;
  }

  // Safety net for the hourly retention sweep: a batch can never be older than
  // the hold ceiling, so one that is has lost its timer and is delivered now.
  function sweep(at) {
    const t = at === undefined ? now() : at;
    let n = 0;
    for (const [key, b] of Array.from(batches)) {
      if (t - b.startedAt >= B.holdMaxMs && flushKey(key, 'max hold')) n++;
    }
    return n;
  }

  function pending(connId) {
    let n = 0;
    for (const b of batches.values()) if (connId === undefined || b.connId === connId) n += b.items.length;
    return n;
  }
  function pendingChats(connId) {
    let n = 0;
    for (const b of batches.values()) if (connId === undefined || b.connId === connId) n++;
    return n;
  }

  return { add, flushChat, flushConnection, flushAll, discardChat, drop, onDeleted, onEdited, sweep, pending, pendingChats };
}

module.exports = { createBatcher, waitFor, UNFINISHED, FINISHED };
