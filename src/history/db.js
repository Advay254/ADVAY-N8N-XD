'use strict';

// Database access for gw_chat_history. The text column is always ciphertext
// (AES-256-GCM through src/crypto.js, bound to the connection id and message id
// as additional authenticated data), so a database dump holds no readable text.

const db = require('../db/pool');
const crypto = require('../crypto');
const { HISTORY: H } = require('../safety/constants');

const aad = (connId, messageId) => `history:${connId}:${messageId}`;
const seal = (connId, messageId, text) => (text ? crypto.encrypt(text, aad(connId, messageId)) : null);
function open(connId, messageId, token) {
  if (!token) return '';
  try { return crypto.decrypt(token, aad(connId, messageId)); } catch { return ''; }
}

// A message that is stored again (live, offline, the echo of a send) keeps its
// row. The only change allowed is owner -> bot, so the echo of a gateway send
// can never turn it into an owner message.
async function insert(connId, m) {
  await db.query(
    `INSERT INTO gw_chat_history (connection_id, chat_key, message_id, at, sender, type, text_enc, quoted_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (connection_id, message_id) DO UPDATE
       SET sender = CASE WHEN EXCLUDED.sender = 'bot' THEN 'bot' ELSE gw_chat_history.sender END`,
    [connId, m.chatKey, m.id, new Date(m.at).toISOString(), m.sender, m.type, seal(connId, m.id, m.text), m.quotedId || null]);
}

async function edit(connId, messageId, text) {
  await db.query('UPDATE gw_chat_history SET text_enc = $3 WHERE connection_id = $1 AND message_id = $2',
    [connId, messageId, seal(connId, messageId, text)]);
}

async function remove(connId, messageId) {
  await db.query('DELETE FROM gw_chat_history WHERE connection_id = $1 AND message_id = $2', [connId, messageId]);
}

// Keeps the newest maxPerChat rows of one chat.
async function trim(connId, chatKey) {
  await db.query(
    `DELETE FROM gw_chat_history
      WHERE connection_id = $1 AND chat_key = $2
        AND message_id NOT IN (
          SELECT message_id FROM gw_chat_history
           WHERE connection_id = $1 AND chat_key = $2
           ORDER BY at DESC, message_id DESC LIMIT $3)`,
    [connId, chatKey, H.maxPerChat]);
}

// Expired rows of one chat (the cheap cleanup done whenever a chat is read).
async function expireChat(connId, keys, now) {
  await db.query('DELETE FROM gw_chat_history WHERE connection_id = $1 AND chat_key = ANY($2) AND at < $3',
    [connId, keys, new Date(now - H.maxAgeMs).toISOString()]);
}

async function recent(connId, keys, limit, now) {
  const res = await db.query(
    `SELECT message_id, at, sender, type, text_enc, quoted_id FROM (
       SELECT message_id, at, sender, type, text_enc, quoted_id FROM gw_chat_history
        WHERE connection_id = $1 AND chat_key = ANY($2) AND at >= $4
        ORDER BY at DESC, message_id DESC LIMIT $3) t
      ORDER BY at ASC, message_id ASC`,
    [connId, keys, limit, new Date(now - H.maxAgeMs).toISOString()]);
  return res.rows.map(r => ({
    id: r.message_id, at: new Date(r.at).getTime(), sender: r.sender, type: r.type,
    text: open(connId, r.message_id, r.text_enc), quotedId: r.quoted_id || null,
  }));
}

async function removeChat(connId, keys) {
  const res = await db.query('DELETE FROM gw_chat_history WHERE connection_id = $1 AND chat_key = ANY($2)', [connId, keys]);
  return res.rowCount || 0;
}
async function removeAll(connId) {
  const res = await db.query('DELETE FROM gw_chat_history WHERE connection_id = $1', [connId]);
  return res.rowCount || 0;
}

async function stats(connId, now) {
  const res = await db.query(
    `SELECT COUNT(DISTINCT chat_key)::int AS chats, COUNT(*)::int AS messages
       FROM gw_chat_history WHERE connection_id = $1 AND at >= $2`,
    [connId, new Date(now - H.maxAgeMs).toISOString()]);
  const r = res.rows[0] || {};
  return { chats: Number(r.chats) || 0, messages: Number(r.messages) || 0 };
}

module.exports = { insert, edit, remove, trim, expireChat, recent, removeChat, removeAll, stats, seal, open };
