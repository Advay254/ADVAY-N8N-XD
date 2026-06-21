'use strict';

/**
 * Lightweight in-memory store.
 *
 * Keeps:
 *   - Last N messages per chat  (for quoted-reply lookup)
 *   - Contacts map              (for name lookups)
 *   - Chats map                 (for /chats endpoint)
 *
 * Contacts + chats are persisted to data/store.json every 30 s.
 * Messages are NOT persisted (they're only needed while the bot is running).
 */

const fs   = require('fs-extra');
const path = require('path');

const STORE_FILE          = path.join(__dirname, '../data/store.json');
const MAX_MESSAGES_PER_CHAT = 100;

// ─── In-memory maps ─────────────────────────────────────────────────
/** @type {Map<string, Map<string, object>>}  jid → messageId → message */
const messageStore = new Map();

/** @type {Map<string, object>}  jid → contact object */
const contactStore = new Map();

/** @type {Map<string, object>}  jid → chat object */
const chatStore    = new Map();

// ─── Persistence ────────────────────────────────────────────────────
function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const data = fs.readJsonSync(STORE_FILE);
      if (data.contacts) {
        for (const [jid, c] of Object.entries(data.contacts)) contactStore.set(jid, c);
      }
      if (data.chats) {
        for (const [jid, c] of Object.entries(data.chats)) chatStore.set(jid, c);
      }
    }
  } catch (e) {
    console.warn('store: could not load from disk —', e.message);
  }
}

function saveStore() {
  try {
    fs.writeJsonSync(STORE_FILE, {
      contacts: Object.fromEntries(contactStore),
      chats:    Object.fromEntries(chatStore),
    });
  } catch (e) {
    console.warn('store: could not save to disk —', e.message);
  }
}

// ─── Message operations ──────────────────────────────────────────────
function storeMessage(jid, message) {
  if (!messageStore.has(jid)) messageStore.set(jid, new Map());
  const chat = messageStore.get(jid);
  chat.set(message.key.id, message);

  // Trim oldest entries when over the limit
  if (chat.size > MAX_MESSAGES_PER_CHAT) {
    const oldest = chat.keys().next().value;
    chat.delete(oldest);
  }
}

/** Returns a single message by ID, or null. */
function getMessage(jid, id) {
  return messageStore.get(jid)?.get(id) || null;
}

/** Returns the last `limit` messages for a chat (chronological order). */
function getMessages(jid, limit = 20) {
  const chat = messageStore.get(jid);
  if (!chat) return [];
  const all = Array.from(chat.values());
  return all.slice(-Math.min(limit, MAX_MESSAGES_PER_CHAT));
}

// ─── Contact operations ──────────────────────────────────────────────
function storeContact(jid, contact) {
  contactStore.set(jid, { ...contactStore.get(jid), ...contact });
}

function getContact(jid)     { return contactStore.get(jid) || null; }
function getAllContacts()     { return Array.from(contactStore.entries()).map(([jid, c]) => ({ jid, ...c })); }

// ─── Chat operations ─────────────────────────────────────────────────
function storeChat(jid, chat) {
  chatStore.set(jid, { ...chatStore.get(jid), ...chat });
}

function getChat(jid)     { return chatStore.get(jid) || null; }
function getAllChats()     { return Array.from(chatStore.entries()).map(([jid, c]) => ({ jid, ...c })); }

// ─── Bind to Baileys socket events ───────────────────────────────────
function bindToSock(sock) {
  sock.ev.on('contacts.upsert', contacts => contacts.forEach(c => storeContact(c.id, c)));
  sock.ev.on('contacts.update', contacts => contacts.forEach(c => storeContact(c.id, c)));
  sock.ev.on('chats.upsert',    chats    => chats.forEach(c    => storeChat(c.id, c)));
  sock.ev.on('chats.update',    chats    => chats.forEach(c    => storeChat(c.id, { ...getChat(c.id), ...c })));
}

// ─── Init ────────────────────────────────────────────────────────────
loadStore();
setInterval(saveStore, 30_000); // flush to disk every 30 s

module.exports = {
  storeMessage, getMessage, getMessages,
  storeContact, getContact, getAllContacts,
  storeChat, getChat, getAllChats,
  bindToSock, saveStore,
};
