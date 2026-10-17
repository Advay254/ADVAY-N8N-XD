'use strict';

// Database access for the table gw_chat_pauses (one row per paused chat).

const db = require('../db/pool');

// Pauses that are still running. Ended pauses are deleted, never returned.
async function load(connId) {
  const res = await db.query(
    `SELECT chat_id, paused_until, created_at, reason FROM gw_chat_pauses
      WHERE connection_id = $1 AND paused_until > now()`, [connId]);
  return res.rows.map(r => ({
    chat: r.chat_id,
    until: new Date(r.paused_until).getTime(),
    created: new Date(r.created_at).getTime(),
    reason: r.reason || null,
  }));
}

async function save(connId, p) {
  await db.query(
    `INSERT INTO gw_chat_pauses (connection_id, chat_id, paused_until, created_at, reason)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (connection_id, chat_id) DO UPDATE
       SET paused_until = EXCLUDED.paused_until, created_at = EXCLUDED.created_at, reason = EXCLUDED.reason`,
    [connId, p.chat, new Date(p.until).toISOString(), new Date(p.created).toISOString(), p.reason || null]);
}

async function remove(connId, chat) {
  await db.query('DELETE FROM gw_chat_pauses WHERE connection_id = $1 AND chat_id = $2', [connId, chat]);
}

// Ended pauses are removed for every connection, whether or not this instance runs it.
async function purgeEnded() {
  const res = await db.query('DELETE FROM gw_chat_pauses WHERE paused_until <= now()');
  return res.rowCount || 0;
}

module.exports = { load, save, remove, purgeEnded };
