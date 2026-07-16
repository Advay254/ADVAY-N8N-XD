'use strict';

// [PATCH] New file — writes every inbound/outbound message into the
// permanent chat_messages log when DATABASE_URL is set. No-op otherwise.
// Failures here are swallowed (logged as a warning) and must never affect
// message sending/receiving.

const { pool, isDbEnabled } = require('./pool');

function sessionKeyFor(chatId, date = new Date()) {
  const isoDate = date.toISOString().slice(0, 10); // UTC YYYY-MM-DD
  return `${chatId}-${isoDate}`;
}

async function logMessage({ chatId, messageId, fromMe, role, content, messageType }) {
  if (!isDbEnabled()) return;
  try {
    await pool.query(
      `INSERT INTO chat_messages (chat_id, session_key, message_id, from_me, role, content, message_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [chatId, sessionKeyFor(chatId), messageId || null, !!fromMe, role, content || null, messageType || null],
    );
  } catch (err) {
    console.warn('[chatLog] failed to log message (non-fatal):', err.message);
  }
}

module.exports = { logMessage, sessionKeyFor };
