'use strict';

const fs   = require('fs-extra');
const path = require('path');

const STORE_FILE            = path.join(__dirname, '../data/store.json');
const MAX_MESSAGES_PER_CHAT = 100;

const messageStore = new Map();
const contactStore = new Map();
const chatStore    = new Map();

function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const data = fs.readJsonSync(STORE_FILE);
      if (data.contacts) Object.entries(data.contacts).forEach(([j, c]) => contactStore.set(j, c));
      if (data.chats)    Object.entries(data.chats).forEach(([j, c])    => chatStore.set(j, c));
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

function storeMessage(jid, message) {
  if (!messageStore.has(jid)) messageStore.set(jid, new Map());
  const chat = messageStore.get(jid);
  chat.set(message.key.id, message);
  if (chat.size > MAX_MESSAGES_PER_CHAT) chat.delete(chat.keys().next().value);
}

function getMessage(jid, id)      { return messageStore.get(jid)?.get(id) || null; }
function getMessages(jid, limit)  { const a = Array.from(messageStore.get(jid)?.values() || []); return a.slice(-Math.min(limit || 20, MAX_MESSAGES_PER_CHAT)); }
function storeContact(jid, c)     { contactStore.set(jid, { ...contactStore.get(jid), ...c }); }
function getContact(jid)          { return contactStore.get(jid) || null; }
function getAllContacts()          { return Array.from(contactStore.entries()).map(([jid, c]) => ({ jid, ...c })); }
function storeChat(jid, c)        { chatStore.set(jid, { ...chatStore.get(jid), ...c }); }
function getChat(jid)             { return chatStore.get(jid) || null; }
function getAllChats()             { return Array.from(chatStore.entries()).map(([jid, c]) => ({ jid, ...c })); }

function bindToSock(sock) {
  sock.ev.on('contacts.upsert', cs => cs.forEach(c => storeContact(c.id, c)));
  sock.ev.on('contacts.update', cs => cs.forEach(c => storeContact(c.id, c)));
  sock.ev.on('chats.upsert',    cs => cs.forEach(c => storeChat(c.id, c)));
  sock.ev.on('chats.update',    cs => cs.forEach(c => storeChat(c.id, { ...getChat(c.id), ...c })));
}

loadStore();
setInterval(saveStore, 30_000);

module.exports = {
  storeMessage, getMessage, getMessages,
  storeContact, getContact, getAllContacts,
  storeChat, getChat, getAllChats,
  bindToSock, saveStore,
};
