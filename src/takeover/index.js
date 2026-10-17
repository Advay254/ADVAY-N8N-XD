'use strict';

// Human takeover (v1.5.2).
//
// When the owner replies to a person from the phone (or any other linked
// device), the gateway notices, and for a while that chat belongs to the human:
//   - the webhook gets no event at all about that chat (nothing is queued, held
//     or replayed later; src/webhook.js asks isSilenced() before it queues),
//   - sends to the chat are refused with the rule chat_paused, also at the very
//     last moment before a queued message is handed to WhatsApp (src/safety),
//   - a pending message batch for the chat is thrown away,
//   - queued sends for the chat fail with the same rule when the pause starts.
// A separate human-only list of phone numbers never gets bot treatment at all
// (rule human_only) and works even while takeover is off.
//
// Direct chats only: groups are never paused. Messages to the connection's own
// number are ignored. Off by default for every connection.
//
// Pauses are kept in memory (read on every message, never from the database
// per message) and saved in the table gw_chat_pauses so a redeploy does not
// wake the bot in the middle of a human conversation. Only the instance that
// holds a connection's lease loads and evaluates its pauses (src/connection.js
// calls attach() and detach()).

const log           = require('../log');
const store         = require('../store');
const jids          = require('../jids');
const connectionsDb = require('../db/connections');
const dbPool        = require('../db/pool');
const tdb           = require('./db');
const S             = require('./settings');
const { TAKEOVER: T, EVENT_RETENTION_MS } = require('../safety/constants');

const MINUTE = 60_000;

// connection id -> { pauses: Map(chat -> pause), ownIds: Map(id -> time), writes: Map(chat -> op), attached, flushing }
const states = new Map();

function st(connId) {
  let s = states.get(connId);
  if (!s) { s = { pauses: new Map(), ownIds: new Map(), writes: new Map(), attached: false, flushing: false, humanSet: null }; states.set(connId, s); }
  return s;
}

const settingsOf = (connId) => {
  const r = connectionsDb.peek(connId);
  return (r && r.takeover) || S.defaults();
};
function isOn(connId) { return settingsOf(connId).enabled === true; }

function notify(connId, event, data) {
  try { require('../webhook').enqueue(connId, event, data); } catch { /* never let a webhook problem break takeover */ }
}

// ── Identifiers ───────────────────────────────────────────────────────
// A person can be addressed by a phone number jid or by a lid. Both forms are
// treated as the same chat where the mapping is known.
function formsOf(connId, jid, alt) {
  const j = jids.bare(jid);
  const out = [j];
  const add = (x) => { const b = jids.bare(x || ''); if (b && !out.includes(b)) out.push(b); };
  if (alt) add(alt);
  if (jids.isPn(j)) add(store.lidForPn(connId, j));
  else if (jids.isLid(j)) add(store.pnForLid(connId, j));
  return out;
}
// The form a pause is stored under: the phone number jid where it is known.
function canon(connId, jid, alt) {
  const f = formsOf(connId, jid, alt);
  return f.find(x => jids.isPn(x)) || f[0];
}
function phoneOf(connId, jid) {
  for (const f of formsOf(connId, jid)) if (jids.isPn(f)) return jids.userPart(f);
  return null;
}

// ── Human-only list ───────────────────────────────────────────────────
function humanSet(connId) {
  const list = settingsOf(connId).humanOnly;
  if (!list || !list.length) return null;
  const s = st(connId);
  if (!s.humanSet || s.humanSet.list !== list) s.humanSet = { list, set: new Set(list) };
  return s.humanSet.set;
}
function isHumanOnly(connId, jid) {
  const set = humanSet(connId);
  if (!set) return false;
  const j = jids.bare(jid);
  if (!jids.isIndividual(j)) return false;
  return formsOf(connId, j).some(f => jids.isPn(f) && set.has(jids.userPart(f)));
}

// ── Pauses ────────────────────────────────────────────────────────────
function armTimer(connId, p) {
  if (p.timer) clearTimeout(p.timer);
  const t = setTimeout(() => { p.timer = null; expire(connId, p, 'expired'); }, Math.max(20, p.until - Date.now()) + 5);
  if (t && t.unref) t.unref();
  p.timer = t;
}

function removePause(connId, p) {
  const s = states.get(connId);
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  if (s && s.pauses.get(p.chat) === p) s.pauses.delete(p.chat);
  persist(connId, p.chat, { type: 'delete' });
}

function expire(connId, p, why) {
  const s = states.get(connId);
  if (!s || s.pauses.get(p.chat) !== p) return;
  removePause(connId, p);
  store.addActivity(connId, 'chat.resumed', { chat: p.chat, reason: why });
  notify(connId, 'chat.resumed', { chatId: p.chat, phone: phoneOf(connId, p.chat), endedAt: Date.now(), reason: why });
}

// The pause that applies to this chat right now, or null. A pause that has run
// out is ended here too, so nothing depends on a timer having fired.
function isPaused(connId, jid, now = Date.now()) {
  const s = states.get(connId);
  if (!s || !s.pauses.size || !isOn(connId)) return null;
  for (const f of formsOf(connId, jid)) {
    const p = s.pauses.get(f);
    if (!p) continue;
    if (p.until <= now) { expire(connId, p, 'expired'); continue; }
    return p;
  }
  return null;
}

// True when no webhook event about this chat may be delivered and the bot must
// not be told anything: the number is on the human-only list, or the chat is paused.
function isSilenced(connId, chat) {
  const j = jids.bare(chat || '');
  if (!jids.isIndividual(j)) return false;
  return isHumanOnly(connId, j) || !!isPaused(connId, j);
}

// Why a send to this chat is refused, or null. Used by the safety engine.
function refusalFor(connId, to, now = Date.now()) {
  const j = jids.bare(to || '');
  if (!jids.isIndividual(j)) return null;
  if (isHumanOnly(connId, j)) {
    return { rule: 'human_only', until: null, message: 'This number is on the human-only list of this connection, so the gateway does not send to it. Use ignorePause only for a deliberate message from the owner.' };
  }
  const p = isPaused(connId, j, now);
  if (p) {
    return { rule: 'chat_paused', until: p.until, message: `This chat is paused because a person replied from the phone. Bot sends are refused until ${new Date(p.until).toISOString()}. Use ignorePause only for a deliberate message from the owner.` };
  }
  return null;
}

function describePause(connId, p) {
  return {
    chatId: p.chat,
    phone: phoneOf(connId, p.chat),
    endsAt: new Date(p.until).toISOString(),
    updatedAt: new Date(p.created).toISOString(),
    reason: p.reason || null,
  };
}

// Starts or extends the pause of a chat so it ends `minutes` after `at`. A pause
// is never shortened by a later, shorter one. Returns { started, pause }.
function startPause(connId, jid, opts) {
  const o = opts || {};
  const s = st(connId);
  const now = Date.now();
  const minutes = Math.min(T.pauseMaxMin, Math.max(T.pauseMinMin, Math.round(Number(o.minutes) || settingsOf(connId).pauseMinutes)));
  const wantUntil = (o.at || now) + minutes * MINUTE;
  const until = Math.min(now + T.pauseMaxMin * MINUTE, wantUntil);
  const forms = formsOf(connId, jid, o.alt);

  let existing = null;
  for (const f of forms) { const p = s.pauses.get(f); if (p && p.until > now) { existing = p; break; } }
  if (existing) {
    existing.until = Math.max(existing.until, until);
    existing.created = now;
    if (o.reason) existing.reason = o.reason;
    armTimer(connId, existing);
    persist(connId, existing.chat, { type: 'save', pause: existing });
    return { started: false, pause: existing };
  }

  const chat = canon(connId, jid, o.alt);
  const p = { chat, until, created: now, reason: o.reason || 'human_reply', timer: null };
  s.pauses.set(chat, p);
  while (s.pauses.size > T.maxPausesPerConn) {
    // The pause that ends soonest goes first.
    let first = null;
    for (const x of s.pauses.values()) if (!first || x.until < first.until) first = x;
    if (first && first !== p) removePause(connId, first); else break;
  }
  armTimer(connId, p);
  persist(connId, chat, { type: 'save', pause: p });
  store.addActivity(connId, 'chat.paused', { chat, reason: p.reason, minutes });
  notify(connId, 'chat.paused', { chatId: chat, phone: phoneOf(connId, chat), pausedAt: now, until, reason: p.reason });

  // Nothing about this chat is delivered or sent from now on: throw away a pending
  // batch (without delivering it) and fail the sends that are still waiting.
  try { for (const f of forms) require('../batching').discardChat(connId, f); } catch { /* batching is optional */ }
  try { require('../safety').cancelQueued(connId, forms); } catch (err) { log.debug('Could not cancel queued sends for a paused chat.', { message: err && err.message }); }
  return { started: true, pause: p };
}

// Returns true when a pause was ended.
function resume(connId, jid, why) {
  const s = states.get(connId);
  if (!s) return false;
  for (const f of formsOf(connId, jid)) {
    const p = s.pauses.get(f);
    if (p) { expire(connId, p, why || 'manual'); return true; }
  }
  return false;
}
function resumeAll(connId, why) {
  const s = states.get(connId);
  if (!s) return 0;
  let n = 0;
  for (const p of Array.from(s.pauses.values())) { expire(connId, p, why || 'manual'); n++; }
  return n;
}

function list(connId, now = Date.now()) {
  const s = states.get(connId);
  if (!s || !isOn(connId)) return [];
  const out = [];
  for (const p of Array.from(s.pauses.values())) {
    if (p.until <= now) { expire(connId, p, 'expired'); continue; }
    out.push(describePause(connId, p));
  }
  return out.sort((a, b) => (a.endsAt < b.endsAt ? -1 : 1));
}

// ── Detecting a human reply ───────────────────────────────────────────
// Ids of messages this gateway sent itself (taken from the result of every send).
function noteOwnSent(connId, id) {
  if (!id) return;
  const s = st(connId);
  s.ownIds.delete(id);
  s.ownIds.set(id, Date.now());
  while (s.ownIds.size > T.ownIdsMax) s.ownIds.delete(s.ownIds.keys().next().value);
}
function isOwn(connId, id) {
  const s = states.get(connId);
  return !!(s && id && s.ownIds.has(id));
}

// An outgoing message (fromMe) of real content was seen in the message stream.
// o: { jid, id, at, viaAppend, alt, selfJids }
//   at         when the message was sent (ms)
//   viaAppend  it arrived as an "append" upsert: that is also how the echo of our
//              own sends arrives, so it waits a moment (appendGraceMs) until our
//              own send has been recorded before it counts as a human reply
// Returns 'started', 'extended', 'deferred' or false.
function noteOutgoing(connId, o) {
  if (!isOn(connId)) return false;
  const j = jids.bare(o.jid || '');
  if (!jids.isIndividual(j)) return false;                       // direct chats only
  const mine = (o.selfJids || []).map(x => jids.bare(x || '')).filter(Boolean);
  const own = connectionsDb.peek(connId);
  if (own && own.phoneNumber) mine.push(`${own.phoneNumber}${jids.PN_SUFFIX}`);
  if (mine.some(m => formsOf(connId, j, o.alt).includes(m))) return false;   // a note to self
  const now = Date.now();
  if (now - (o.at || now) > T.replyMaxAgeMs) return false;      // history sync and offline catch-up
  if (o.id && isOwn(connId, o.id)) return false;                // sent by this gateway
  const go = () => {
    if (!isOn(connId) || (o.id && isOwn(connId, o.id))) return false;
    const r = startPause(connId, j, { reason: 'human_reply', alt: o.alt });
    return r.started ? 'started' : 'extended';
  };
  if (o.viaAppend) {
    const t = setTimeout(go, T.appendGraceMs);
    if (t && t.unref) t.unref();
    return 'deferred';
  }
  return go();
}

// ── Saving pauses ─────────────────────────────────────────────────────
function persist(connId, chat, op) {
  const s = states.get(connId);
  if (!s) return;
  s.writes.set(chat, op);
  flushWrites(connId).catch(() => {});
}

async function flushWrites(connId) {
  const s = states.get(connId);
  if (!s || s.flushing) return;
  s.flushing = true;
  try {
    while (s.writes.size && dbPool.isReady()) {
      const [chat, op] = s.writes.entries().next().value;
      try {
        if (op.type === 'save') await tdb.save(connId, { chat, until: op.pause.until, created: op.pause.created, reason: op.pause.reason });
        else await tdb.remove(connId, chat);
        if (s.writes.get(chat) === op) s.writes.delete(chat);
        else if (s.writes.has(chat)) { /* a newer write is waiting: the loop saves it next */ }
      } catch (err) {
        if (err && err.code === '23503') { s.writes.delete(chat); continue; }   // the connection was deleted
        log.debug('Could not save a chat pause; will retry.', { message: err && err.message });
        return;
      }
    }
  } finally { s.flushing = false; }
}

// ── Lifecycle (called by src/connection.js) ───────────────────────────
// Loads the pauses that are still running. Only called while this instance
// holds the connection's lease, before the socket is created.
async function attach(connId) {
  const s = st(connId);
  if (s.attached) return;
  s.attached = true;
  let rows = [];
  try { if (dbPool.isReady()) rows = await tdb.load(connId); }
  catch (err) { log.warn('Could not load the chat pauses; starting empty.', { message: err && err.message }); }
  const now = Date.now();
  for (const r of rows) {
    if (r.until <= now || s.pauses.has(r.chat)) continue;
    const p = { chat: r.chat, until: r.until, created: r.created, reason: r.reason, timer: null };
    s.pauses.set(r.chat, p);
    armTimer(connId, p);
  }
  startMaintenance();
}

function detach(connId) {
  const s = states.get(connId);
  if (!s) return;
  flushWrites(connId).catch(() => {});
  for (const p of s.pauses.values()) if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  states.delete(connId);
}

async function flushAll() {
  await Promise.all(Array.from(states.keys()).map(id => flushWrites(id).catch(() => {})));
}

// Every 15 seconds: unsaved writes are retried, and ended pauses are removed from
// the table for every connection.
let maintenance = null;
function startMaintenance() {
  if (maintenance) return;
  maintenance = setInterval(() => {
    for (const id of Array.from(states.keys())) flushWrites(id).catch(() => {});
    if (dbPool.isReady()) tdb.purgeEnded().catch(err => log.debug('Chat pause purge failed', { message: err && err.message }));
  }, 15_000);
  if (maintenance.unref) maintenance.unref();
}

// Hourly sweep (src/retention.js): ended pauses, old own message ids.
function sweep(now = Date.now()) {
  let n = 0;
  for (const [connId, s] of Array.from(states)) {
    for (const p of Array.from(s.pauses.values())) if (p.until <= now) { expire(connId, p, 'expired'); n++; }
    for (const [id, t] of s.ownIds) { if (now - t >= EVENT_RETENTION_MS) { s.ownIds.delete(id); n++; } else break; }   // oldest first
  }
  if (dbPool.isReady()) tdb.purgeEnded().catch(() => {});
  return n;
}

// ── Settings (API) ────────────────────────────────────────────────────
async function updateSettings(connRow, V, body) {
  const was = !!(connRow.takeover && connRow.takeover.enabled);
  const next = S.validateUpdate(V, body, connRow.takeover);
  const saved = await connectionsDb.updateTakeover(connRow.id, next);
  if (was && !saved.enabled) resumeAll(connRow.id, 'takeover_off');   // with takeover off the bot is back everywhere
  return saved;
}

module.exports = {
  isOn, isHumanOnly, isPaused, isSilenced, refusalFor,
  startPause, resume, resumeAll, list, describePause,
  noteOutgoing, noteOwnSent, isOwn,
  attach, detach, flushAll, sweep, updateSettings, settingsOf,
  _internals: { states, formsOf, canon },
};
