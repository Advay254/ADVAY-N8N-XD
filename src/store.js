'use strict';

// In-memory cache of recent messages, contacts, chats, received statuses and
// recent activity, kept separately for every connection and bounded per
// connection. Nothing here is written to disk or to the database; it is
// rebuilt from WhatsApp events after a restart. purgeConnection() must be
// called when a connection is removed so a later connection can never inherit
// its cache.
//
// Every collection evicts its oldest entries when it reaches its bound, so a
// busy account cannot grow memory without limit.

const { BOUNDS, EVENT_RETENTION_MS } = require('./safety/constants');
const jids = require('./jids');

const MAX_MESSAGE_CHATS     = 200;    // chats that keep recent messages
const MAX_MESSAGES_PER_CHAT = 50;
const MAX_MESSAGES_TOTAL    = 3_000;  // across all chats of one connection
const MAX_CONTACTS          = 5_000;
const MAX_CHATS             = 2_000;
const MAX_LID_MAP           = 5_000;

const conns = new Map(); // connection id -> bucket
const stamps = new WeakMap(); // message object -> time it was stored

function bucket(connId) {
  let b = conns.get(connId);
  if (!b) {
    b = {
      messages: new Map(),   // jid -> Map(messageId -> message); most recently used last
      messageCount: 0,
      contacts: new Map(),
      chats: new Map(),
      lidToPn: new Map(),
      pnToLid: new Map(),
      statuses: [],          // newest first
      activity: [],          // newest first
    };
    conns.set(connId, b);
  }
  return b;
}

// Re-inserting a key moves it to the end of a Map, so the first key is always
// the least recently used one.
function touch(map, key, value) { map.delete(key); map.set(key, value); }
function evictOldest(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

// ── Messages ──────────────────────────────────────────────────────────
function storeMessage(jid, message, connId) {
  const b = bucket(connId);
  let chat = b.messages.get(jid);
  if (!chat) chat = new Map();
  const had = chat.has(message.key.id);
  if (message && typeof message === 'object') stamps.set(message, Date.now());
  chat.set(message.key.id, message);
  if (!had) b.messageCount += 1;
  touch(b.messages, jid, chat);

  while (chat.size > MAX_MESSAGES_PER_CHAT) { chat.delete(chat.keys().next().value); b.messageCount -= 1; }
  while (b.messages.size > MAX_MESSAGE_CHATS || b.messageCount > MAX_MESSAGES_TOTAL) {
    const oldestJid = b.messages.keys().next().value;
    if (oldestJid === undefined) break;
    if (oldestJid === jid && b.messages.size === 1) break;
    b.messageCount -= b.messages.get(oldestJid).size;
    b.messages.delete(oldestJid);
  }
}

function getMessage(jid, id, connId) {
  const b = conns.get(connId);
  return (b && b.messages.get(jid)?.get(id)) || null;
}
function getMessages(jid, limit, connId) {
  const b = conns.get(connId);
  const a = Array.from((b && b.messages.get(jid)?.values()) || []);
  return a.slice(-Math.min(limit || 20, MAX_MESSAGES_PER_CHAT));
}

// ── Contacts and chats ────────────────────────────────────────────────
function storeContact(jid, c, connId) {
  const b = bucket(connId);
  touch(b.contacts, jid, { ...b.contacts.get(jid), ...c });
  evictOldest(b.contacts, MAX_CONTACTS);
  // Remember phone number / lid pairs when the contact carries both.
  const lid = c.lid || (jids.isLid(jid) ? jid : null);
  const pn  = c.phoneNumber || c.pn || (jids.isPn(jid) ? jid : null);
  if (lid && pn) setLidPn(connId, lid, pn);
}
function getContact(jid, connId) {
  const b = conns.get(connId);
  return (b && b.contacts.get(jid)) || null;
}
function getAllContacts(connId) {
  const b = conns.get(connId);
  if (!b) return [];
  return Array.from(b.contacts.entries()).map(([jid, c]) => ({ jid, ...c }));
}
function storeChat(jid, c, connId) {
  const b = bucket(connId);
  touch(b.chats, jid, { ...b.chats.get(jid), ...c });
  evictOldest(b.chats, MAX_CHATS);
}
function getChat(jid, connId) {
  const b = conns.get(connId);
  return (b && b.chats.get(jid)) || null;
}
function getAllChats(connId) {
  const b = conns.get(connId);
  if (!b) return [];
  return Array.from(b.chats.entries()).map(([jid, c]) => ({ jid, ...c }));
}

// ── Phone number <-> lid mapping ──────────────────────────────────────
function normPn(pn)   { return pn ? jids.bare(pn.includes('@') ? pn : `${pn}${jids.PN_SUFFIX}`) : null; }
function setLidPn(connId, lid, pn) {
  const l = jids.bare(lid), p = normPn(pn);
  if (!l || !p || !jids.isLid(l) || !jids.isPn(p)) return;
  const b = bucket(connId);
  touch(b.lidToPn, l, p);
  touch(b.pnToLid, p, l);
  evictOldest(b.lidToPn, MAX_LID_MAP);
  evictOldest(b.pnToLid, MAX_LID_MAP);
}
function pnForLid(connId, lid) {
  const b = conns.get(connId);
  return (b && b.lidToPn.get(jids.bare(lid))) || null;
}
function lidForPn(connId, pn) {
  const b = conns.get(connId);
  return (b && b.pnToLid.get(jids.bare(pn))) || null;
}

// ── Received statuses and activity (newest first) ─────────────────────
function pushBounded(arr, item, max) {
  arr.unshift(item);
  if (arr.length > max) arr.length = max;
}
function addStatus(connId, item) { pushBounded(bucket(connId).statuses, item, BOUNDS.statuses); }
function listStatuses(connId, limit) {
  const b = conns.get(connId);
  return b ? b.statuses.slice(0, limit || 50) : [];
}
function addActivity(connId, type, detail) {
  pushBounded(bucket(connId).activity, { at: Date.now(), type, ...(detail || {}) }, BOUNDS.activity);
}
function listActivity(connId, limit) {
  const b = conns.get(connId);
  return b ? b.activity.slice(0, limit || 50) : [];
}

// Phone-number JIDs to address a status post to: recent chats first, then
// contacts, capped. Individual chats only (never groups or broadcasts).
function statusAudience(connId, extraJids, max) {
  const cap = max || BOUNDS.statusAudience;
  const b = conns.get(connId);
  const seen = new Set();
  const out = [];
  const add = (jid) => {
    if (!jid || out.length >= cap) return;
    let j = jids.bare(jid);
    if (jids.isLid(j)) j = pnForLid(connId, j) || j;
    if (!jids.isPn(j) && !jids.isLid(j)) return;
    if (seen.has(j)) return;
    seen.add(j);
    out.push(j);
  };
  for (const j of (extraJids || [])) add(j);
  if (b) {
    const chats = Array.from(b.chats.entries())
      .filter(([jid]) => jids.isIndividual(jid))
      .sort((a, c) => (Number(c[1].conversationTimestamp?.low ?? c[1].conversationTimestamp) || 0)
                    - (Number(a[1].conversationTimestamp?.low ?? a[1].conversationTimestamp) || 0));
    for (const [jid] of chats) add(jid);
    for (const [jid, c] of b.contacts) {
      if (c && c.isBlocked) continue;
      add(jid);
    }
  }
  return out;
}

// ── Wiring ────────────────────────────────────────────────────────────
function bindToSock(sock, connId) {
  sock.ev.on('contacts.upsert', cs => cs.forEach(c => c && c.id && storeContact(c.id, c, connId)));
  sock.ev.on('contacts.update', cs => cs.forEach(c => c && c.id && storeContact(c.id, c, connId)));
  sock.ev.on('chats.upsert',    cs => cs.forEach(c => c && c.id && storeChat(c.id, c, connId)));
  sock.ev.on('chats.update',    cs => cs.forEach(c => c && c.id && storeChat(c.id, { ...getChat(c.id, connId), ...c }, connId)));
  // Emitted by newer Baileys versions; harmless where it never fires.
  sock.ev.on('lid-mapping.update', (m) => { if (m && m.lid && m.pn) setLidPn(connId, m.lid, m.pn); });
}

function purgeConnection(connId) { conns.delete(connId); }

// Nothing that came from WhatsApp events is kept longer than the retention
// limit (25 hours). Contacts, chats and phone/lid pairs are address-book data,
// not events, and stay bounded by count only.
function pruneOld(now) {
  const cutoff = (now || Date.now()) - EVENT_RETENTION_MS;
  for (const b of conns.values()) {
    b.statuses = b.statuses.filter(s => (s.receivedAt || 0) >= cutoff || !s.receivedAt);
    b.activity = b.activity.filter(a => (a.at || 0) >= cutoff);
    for (const [jid, chat] of b.messages) {
      for (const [id, m] of chat) {
        const t = stamps.get(m);
        if (t !== undefined && t < cutoff) { chat.delete(id); b.messageCount -= 1; }
      }
      if (chat.size === 0) b.messages.delete(jid);
    }
  }
}
const pruneTimer = setInterval(() => pruneOld(), 10 * 60_000);
if (pruneTimer.unref) pruneTimer.unref();

module.exports = {
  storeMessage, getMessage, getMessages,
  storeContact, getContact, getAllContacts,
  storeChat, getChat, getAllChats,
  setLidPn, pnForLid, lidForPn,
  addStatus, listStatuses, addActivity, listActivity, statusAudience,
  bindToSock, purgeConnection, pruneOld,
};
