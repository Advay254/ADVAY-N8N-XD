'use strict';

const fs   = require('fs-extra');
const path = require('path');

const STORE_FILE            = path.join(__dirname, '../data/store.json');
const MAX_MESSAGES_PER_CHAT = 100;
const DEFAULT_SESSION       = 'default';

// [PATCH] Multi-session: every Map is now keyed by "sessionName::jid"
// internally instead of bare "jid", so two sessions that both happen to
// have the same phone number as a contact/chat never collide. Every public
// function gained an optional sessionName param defaulting to 'default',
// so every existing call site keeps working unchanged.
const messageStore = new Map();
const contactStore = new Map();
const chatStore    = new Map();

function compositeKey(sessionName, jid) { return `${sessionName}::${jid}`; }

function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const data = fs.readJsonSync(STORE_FILE);
      if (data.contacts) Object.entries(data.contacts).forEach(([k, c]) => contactStore.set(k, c));
      if (data.chats)    Object.entries(data.chats).forEach(([k, c])    => chatStore.set(k, c));
    }
  } catch (e) { console.warn('store: could not load —', e.message); }
}

function saveStore() {
  try {
    fs.writeJsonSync(STORE_FILE, {
      contacts: Object.fromEntries(contactStore),
      chats:    Object.fromEntries(chatStore),
    });
  } catch (e) { console.warn('store: could not save —', e.message); }
}

function storeMessage(jid, message, sessionName = DEFAULT_SESSION) {
  const key = compositeKey(sessionName, jid);
  if (!messageStore.has(key)) messageStore.set(key, new Map());
  const chat = messageStore.get(key);
  chat.set(message.key.id, message);
  if (chat.size > MAX_MESSAGES_PER_CHAT) chat.delete(chat.keys().next().value);
}

function getMessage(jid, id, sessionName = DEFAULT_SESSION) {
  return messageStore.get(compositeKey(sessionName, jid))?.get(id) || null;
}
function getMessages(jid, limit, sessionName = DEFAULT_SESSION) {
  const a = Array.from(messageStore.get(compositeKey(sessionName, jid))?.values() || []);
  return a.slice(-Math.min(limit || 20, MAX_MESSAGES_PER_CHAT));
}
function storeContact(jid, c, sessionName = DEFAULT_SESSION) {
  const key = compositeKey(sessionName, jid);
  contactStore.set(key, { ...contactStore.get(key), ...c });
}
function getContact(jid, sessionName = DEFAULT_SESSION) {
  return contactStore.get(compositeKey(sessionName, jid)) || null;
}
function getAllContacts(sessionName = DEFAULT_SESSION) {
  const prefix = `${sessionName}::`;
  return Array.from(contactStore.entries())
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, c]) => ({ jid: k.slice(prefix.length), ...c }));
}
function storeChat(jid, c, sessionName = DEFAULT_SESSION) {
  const key = compositeKey(sessionName, jid);
  chatStore.set(key, { ...chatStore.get(key), ...c });
}
function getChat(jid, sessionName = DEFAULT_SESSION) {
  return chatStore.get(compositeKey(sessionName, jid)) || null;
}
function getAllChats(sessionName = DEFAULT_SESSION) {
  const prefix = `${sessionName}::`;
  return Array.from(chatStore.entries())
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, c]) => ({ jid: k.slice(prefix.length), ...c }));
}

function bindToSock(sock, sessionName = DEFAULT_SESSION) {
  sock.ev.on('contacts.upsert', cs => cs.forEach(c => storeContact(c.id, c, sessionName)));
  sock.ev.on('contacts.update', cs => cs.forEach(c => storeContact(c.id, c, sessionName)));
  sock.ev.on('chats.upsert',    cs => cs.forEach(c => storeChat(c.id, c, sessionName)));
  sock.ev.on('chats.update',    cs => cs.forEach(c => storeChat(c.id, { ...getChat(c.id, sessionName), ...c }, sessionName)));
}

loadStore();
setInterval(saveStore, 30_000);

module.exports = {
  storeMessage, getMessage, getMessages,
  storeContact, getContact, getAllContacts,
  storeChat, getChat, getAllChats,
  bindToSock, saveStore,
};
