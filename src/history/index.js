'use strict';

// Chat history (v1.5.3).
//
// A short rolling record of the recent messages of each PERSONAL chat, kept in
// the gateway's own database and read through GET /history (a tool for an n8n AI
// agent). It is never pushed into webhook events.
//
// What is stored: only one to one chats. Never groups, status updates, broadcast
// lists, channels, the connection's own number, or numbers on the human-only
// list. Per message: the connection, a chat key, the message id, the time, who
// sent it (contact, bot or owner), the type, the text (encrypted) and the id of
// a quoted message. Never files, media keys or links. At most 12 messages per
// chat, nothing older than 25 hours, at most 2000 characters of text.
//
// Writing never slows the message handler or a send: every write goes into a
// small bounded in-memory queue that is flushed in the background. When the
// database is not available the writes are dropped quietly. OFF by default.

const log           = require('../log');
const store         = require('../store');
const jids          = require('../jids');
const connectionsDb = require('../db/connections');
const dbPool        = require('../db/pool');
const hdb           = require('./db');
const S             = require('./settings');
const { HISTORY: H } = require('../safety/constants');

// Message types that are stored. Reactions, protocol messages (edits, deletes)
// and housekeeping are not.
const STORE_TYPES = new Set(['text', 'image', 'video', 'audio', 'document', 'sticker', 'location', 'live_location',
  'contact', 'contacts', 'poll', 'video_note', 'button_reply', 'list_reply']);

// connection id -> { queue: [op], timer, flushing: Promise|null }
const states = new Map();
function st(connId) {
  let s = states.get(connId);
  if (!s) { s = { queue: [], timer: null, flushing: null }; states.set(connId, s); }
  return s;
}

const settingsOf = (connId) => {
  const r = connectionsDb.peek(connId);
  return (r && r.chatHistory) || S.defaults();
};
const isOn = (connId) => settingsOf(connId).enabled === true;

const takeover = () => require('../takeover');

// ── Chat keys ─────────────────────────────────────────────────────────
// All the forms one person can have: phone number jid, lid.
function formsOf(connId, jid, alt) {
  const j = jids.bare(jid || '');
  const out = j ? [j] : [];
  const add = (x) => { const b = jids.bare(x || ''); if (b && !out.includes(b)) out.push(b); };
  if (alt) add(alt);
  if (jids.isPn(j)) add(store.lidForPn(connId, j));
  else if (jids.isLid(j)) add(store.pnForLid(connId, j));
  return out;
}

// The key a chat is stored under: the phone number digits where they are known,
// otherwise the lid form. Null for anything that is not a personal chat.
function chatKeyFor(connId, jid, alt) {
  const j = jids.bare(jid || '');
  if (!jids.isIndividual(j)) return null;
  const pn = formsOf(connId, j, alt).find(f => jids.isPn(f));
  return pn ? jids.userPart(pn) : j;
}

// Every key a lookup must try: a chat may have been stored under either form.
function lookupKeys(connId, jid) {
  const keys = [];
  for (const f of formsOf(connId, jid)) keys.push(jids.isPn(f) ? jids.userPart(f) : f);
  return Array.from(new Set(keys));
}

function isSelf(connId, jid, alt, selfJids) {
  const mine = (selfJids || []).map(x => jids.bare(x || '')).filter(Boolean);
  const own = connectionsDb.peek(connId);
  if (own && own.phoneNumber) mine.push(`${own.phoneNumber}${jids.PN_SUFFIX}`);
  if (!mine.length) return false;
  const forms = formsOf(connId, jid, alt);
  return mine.some(m => forms.includes(m));
}

function storable(connId, jid, alt, selfJids) {
  if (!isOn(connId)) return null;
  const j = jids.bare(jid || '');
  if (!jids.isIndividual(j)) return null;                 // groups, status, broadcast lists, channels
  if (isSelf(connId, j, alt, selfJids)) return null;      // messages to self
  try { if (takeover().isHumanOnly(connId, j) || (alt && takeover().isHumanOnly(connId, alt))) return null; } catch { /* takeover is optional */ }
  return chatKeyFor(connId, j, alt);
}

// ── Write queue ───────────────────────────────────────────────────────
const cut = (t) => { const s = String(t == null ? '' : t); return s.length > H.maxTextChars ? s.slice(0, H.maxTextChars) : s; };

function push(connId, op) {
  const s = st(connId);
  op.queuedAt = Date.now();
  s.queue.push(op);
  while (s.queue.length > H.queueMax) s.queue.shift();
  if (!s.timer) {
    s.timer = setTimeout(() => { s.timer = null; flush(connId).catch(() => {}); }, H.flushEveryMs);
    if (s.timer.unref) s.timer.unref();
  }
}

// Sends the waiting writes to the database in small batches. Never throws. When
// the database is not ready the waiting writes are dropped.
function flush(connId) {
  const s = states.get(connId);
  if (!s) return Promise.resolve();
  if (s.flushing) return s.flushing;
  const run = (async () => {
    {
      while (s.queue.length) {
        if (!dbPool.isReady()) { s.queue.length = 0; log.debug('Chat history writes dropped: the database is not available.'); return; }
        const batch = s.queue.splice(0, H.flushBatch);
        const touched = new Set();
        for (const op of batch) {
          try {
            if (op.kind === 'insert') {
              if (!isOn(connId)) continue;                // switched off while waiting
              await hdb.insert(connId, op); touched.add(op.chatKey);
            } else if (op.kind === 'edit') { if (isOn(connId)) await hdb.edit(connId, op.id, op.text); }
            else if (op.kind === 'remove') await hdb.remove(connId, op.id);
          } catch (err) { log.debug('A chat history write was dropped.', { message: err && err.message }); }
        }
        for (const key of touched) { try { await hdb.trim(connId, key); } catch (err) { log.debug('Chat history trim failed.', { message: err && err.message }); } }
      }
    }
  })();
  // Cleared after the assignment, so a flush that finishes without waiting cannot leave a finished promise behind.
  s.flushing = run;
  run.then(() => { if (s.flushing === run) s.flushing = null; }, () => { if (s.flushing === run) s.flushing = null; });
  return run;
}

async function flushAll() {
  await Promise.all(Array.from(states.keys()).map(id => flush(id).catch(() => {})));
}

function enqueueInsert(connId, chatKey, m) {
  const now = Date.now();
  const at = Number(m.at) || now;
  if (now - at > H.maxAgeMs) return false;                // a late old message is never stored
  push(connId, { kind: 'insert', chatKey, id: m.id, at: Math.min(at, now), sender: m.sender, type: m.type,
    text: cut(m.text), quotedId: m.quotedId ? String(m.quotedId).slice(0, 128) : null });
  return true;
}

// ── Capture ───────────────────────────────────────────────────────────
// m: { jid, alt, id, at, type, text, quotedId, selfJids }

// A message from the other person.
function noteIncoming(connId, m) {
  try {
    if (!m.id || !STORE_TYPES.has(m.type)) return false;
    const key = storable(connId, m.jid, m.alt, m.selfJids);
    if (!key) return false;
    return enqueueInsert(connId, key, { ...m, sender: 'contact' });
  } catch (err) { log.debug('Chat history capture failed.', { message: err && err.message }); return false; }
}

// An outgoing message seen in the message stream (typed on the phone or another
// linked device, or the echo of a send made through the gateway). It waits a
// moment so that the gateway's own record of the id is in place first; the echo
// of a gateway send is then stored as bot, never as owner.
function noteOutgoingSeen(connId, m) {
  try {
    if (!m.id || !STORE_TYPES.has(m.type)) return false;
    const key = storable(connId, m.jid, m.alt, m.selfJids);
    if (!key) return false;
    const t = setTimeout(() => {
      try {
        if (!isOn(connId)) return;
        const sender = takeover().isOwn(connId, m.id) ? 'bot' : 'owner';
        enqueueInsert(connId, key, { ...m, sender });
      } catch { /* never breaks anything */ }
    }, H.ownerGraceMs);
    if (t && t.unref) t.unref();
    return true;
  } catch (err) { log.debug('Chat history capture failed.', { message: err && err.message }); return false; }
}

// A message sent through the gateway (called by the safety engine when the send
// succeeded). d is the small description the send route put in the spec.
function noteSent(connId, o) {
  try {
    const d = o.history;
    if (!d || !o.id || !STORE_TYPES.has(d.type)) return false;
    const key = storable(connId, o.to, null, null);
    if (!key) return false;
    return enqueueInsert(connId, key, { id: o.id, at: Date.now(), sender: 'bot', type: d.type, text: d.text, quotedId: d.quotedId });
  } catch (err) { log.debug('Chat history capture failed.', { message: err && err.message }); return false; }
}

function onEdited(connId, id, text) {
  if (!id || !isOn(connId)) return;
  push(connId, { kind: 'edit', id, text: cut(text) });
}
function onDeleted(connId, id) {
  if (!id) return;
  if (!isOn(connId)) return;
  push(connId, { kind: 'remove', id });
}

// ── Reading ───────────────────────────────────────────────────────────
const NOTE_NONE = 'No messages recorded with this number. You have either never talked to them, or the last conversation is older than 25 hours.';
const NOTE_OFF = 'Chat history is switched off for this connection, so nothing is recorded.';
const NOTE_HUMAN = 'This chat is marked human only, so no history is recorded for it.';

// Works out what a request for one chat means. Returns
// { error } (a 400 message) or { keys, chat, humanOnly }.
function resolveChat(connId, jid) {
  const j = jids.bare(jid || '');
  if (!jids.isIndividual(j) || isSelf(connId, j, null, null)) {
    return { error: 'Chat history is only kept for personal chats. Use the phone number of a person, not a group, a status, a broadcast list, a channel or the connection\'s own number.' };
  }
  const keys = lookupKeys(connId, j);
  const pn = formsOf(connId, j).find(f => jids.isPn(f));
  let human = false;
  try { human = takeover().isHumanOnly(connId, j); } catch { /* optional */ }
  return { keys, chat: pn ? jids.userPart(pn) : j, humanOnly: human };
}

// Returns the body of the answer. Reading is a database read and does not count
// against the safety engine's limits.
async function read(connId, jid, limit, now = Date.now()) {
  const r = resolveChat(connId, jid);
  if (r.error) return { status: 400, body: { success: false, error: r.error } };
  const none = (note) => ({ status: 200, body: { success: true, found: false, chat: r.chat, count: 0, messages: [], note } });
  if (!isOn(connId)) return none(NOTE_OFF);
  if (r.humanOnly) return none(NOTE_HUMAN);
  // What was just said is included, but a slow database never holds the answer for long.
  await Promise.race([flush(connId), new Promise((resolve) => { const t = setTimeout(resolve, 2000); if (t && t.unref) t.unref(); })]);
  await hdb.expireChat(connId, r.keys, now).catch(() => {});
  const rows = await hdb.recent(connId, r.keys, Math.min(H.maxPerChat, Math.max(1, limit || H.maxPerChat)), now);
  if (!rows.length) return none(NOTE_NONE);
  return {
    status: 200,
    body: {
      success: true, found: true, chat: r.chat, count: rows.length,
      messages: rows.map(m => ({
        id: m.id, at: new Date(m.at).toISOString(), timestamp: m.at,
        ageSeconds: Math.max(0, Math.round((now - m.at) / 1000)),
        from: m.sender, direction: m.sender === 'contact' ? 'in' : 'out',
        type: m.type, text: m.text, quotedId: m.quotedId,
      })),
    },
  };
}

async function clearChat(connId, jid) {
  const r = resolveChat(connId, jid);
  if (r.error) return { error: r.error };
  const s = states.get(connId);
  if (s) s.queue = s.queue.filter(op => op.kind !== 'insert' || !r.keys.includes(op.chatKey));
  return { removed: await hdb.removeChat(connId, r.keys), chat: r.chat };
}

async function clearAll(connId) {
  const s = states.get(connId);
  if (s) s.queue.length = 0;
  return { removed: await hdb.removeAll(connId) };
}

async function stats(connId, now = Date.now()) {
  if (!dbPool.isReady()) return { chats: 0, messages: 0 };
  try { return await hdb.stats(connId, now); } catch { return { chats: 0, messages: 0 }; }
}

// ── Lifecycle ─────────────────────────────────────────────────────────
// A connection that is removed or logged out: its waiting writes are dropped and
// its stored history goes (the rows also go with the connection row, by cascade).
function drop(connId) {
  const s = states.get(connId);
  if (s) { if (s.timer) clearTimeout(s.timer); s.queue.length = 0; states.delete(connId); }
}
function purge(connId) {
  drop(connId);
  if (!dbPool.isReady()) return Promise.resolve(0);
  return hdb.removeAll(connId).catch(err => { log.debug('Could not clear chat history.', { message: err && err.message }); return 0; });
}

// Retention sweep: waiting writes older than 25 hours cannot exist for long, but
// the rule is enforced anyway. The rows themselves are swept by src/retention.js.
function sweep(now = Date.now()) {
  let n = 0;
  for (const s of states.values()) {
    const keep = s.queue.filter(op => now - op.queuedAt < H.maxAgeMs);
    n += s.queue.length - keep.length;
    s.queue = keep;
  }
  return n;
}

// Settings update (API). Switching off deletes the stored history at once.
async function updateSettings(connRow, V, body) {
  const was = !!(connRow.chatHistory && connRow.chatHistory.enabled);
  const next = S.validateUpdate(V, body, connRow.chatHistory);
  const saved = await connectionsDb.updateChatHistory(connRow.id, next);
  if (was && !saved.enabled) await purge(connRow.id);
  return saved;
}

module.exports = {
  isOn, settingsOf, chatKeyFor, lookupKeys, storable,
  noteIncoming, noteOutgoingSeen, noteSent, onEdited, onDeleted,
  read, clearChat, clearAll, stats, resolveChat,
  flush, flushAll, drop, purge, sweep, updateSettings,
  STORE_TYPES, NOTES: { none: NOTE_NONE, off: NOTE_OFF, human: NOTE_HUMAN },
  _internals: { states },
};
