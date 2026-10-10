'use strict';

// In-memory cache of recent messages, contacts and chats, kept separately for
// every connection. Maps are keyed by "<connectionId>::<jid>" so two
// connections that share a contact never see each other's data.
//
// Nothing here is written to disk. It is rebuilt from WhatsApp events after a
// restart. purgeConnection() must be called when a connection is removed so a
// later connection can never inherit its cache.

const MAX_MESSAGES_PER_CHAT = 100;

const messageStore = new Map();
const contactStore = new Map();
const chatStore    = new Map();

function compositeKey(connId, jid) { return `${connId}::${jid}`; }

function storeMessage(jid, message, connId) {
  const key = compositeKey(connId, jid);
  if (!messageStore.has(key)) messageStore.set(key, new Map());
  const chat = messageStore.get(key);
  chat.set(message.key.id, message);
  if (chat.size > MAX_MESSAGES_PER_CHAT) chat.delete(chat.keys().next().value);
}

function getMessage(jid, id, connId) {
  return messageStore.get(compositeKey(connId, jid))?.get(id) || null;
}
function getMessages(jid, limit, connId) {
  const a = Array.from(messageStore.get(compositeKey(connId, jid))?.values() || []);
  return a.slice(-Math.min(limit || 20, MAX_MESSAGES_PER_CHAT));
}
function storeContact(jid, c, connId) {
  const key = compositeKey(connId, jid);
  contactStore.set(key, { ...contactStore.get(key), ...c });
}
function getContact(jid, connId) {
  return contactStore.get(compositeKey(connId, jid)) || null;
}
function getAllContacts(connId) {
  const prefix = `${connId}::`;
  return Array.from(contactStore.entries())
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, c]) => ({ jid: k.slice(prefix.length), ...c }));
}
function storeChat(jid, c, connId) {
  const key = compositeKey(connId, jid);
  chatStore.set(key, { ...chatStore.get(key), ...c });
}
function getChat(jid, connId) {
  return chatStore.get(compositeKey(connId, jid)) || null;
}
function getAllChats(connId) {
  const prefix = `${connId}::`;
  return Array.from(chatStore.entries())
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, c]) => ({ jid: k.slice(prefix.length), ...c }));
}

function bindToSock(sock, connId) {
  sock.ev.on('contacts.upsert', cs => cs.forEach(c => storeContact(c.id, c, connId)));
  sock.ev.on('contacts.update', cs => cs.forEach(c => storeContact(c.id, c, connId)));
  sock.ev.on('chats.upsert',    cs => cs.forEach(c => storeChat(c.id, c, connId)));
  sock.ev.on('chats.update',    cs => cs.forEach(c => storeChat(c.id, { ...getChat(c.id, connId), ...c }, connId)));
}

function purgeConnection(connId) {
  const prefix = `${connId}::`;
  for (const map of [messageStore, contactStore, chatStore]) {
    for (const key of Array.from(map.keys())) {
      if (key.startsWith(prefix)) map.delete(key);
    }
  }
}

module.exports = {
  storeMessage, getMessage, getMessages,
  storeContact, getContact, getAllContacts,
  storeChat, getChat, getAllChats,
  bindToSock, purgeConnection,
};
