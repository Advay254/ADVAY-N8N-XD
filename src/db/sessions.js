'use strict';

// [PATCH] New file — CRUD for the wa_sessions registry (named sessions
// beyond the single "default" one). Only usable when DATABASE_URL is set;
// the dashboard's Sessions UI checks isDbEnabled() before ever calling
// these, per the same rule everywhere else in this codebase.

const { pool } = require('./pool');
const setting  = require('../../setting');

const DEFAULT_SESSION = 'default';
const NAME_PATTERN     = /^[a-z0-9][a-z0-9_-]{1,31}$/i;

function isValidSessionName(name) {
  return typeof name === 'string' && NAME_PATTERN.test(name) && name.toLowerCase() !== DEFAULT_SESSION;
}

async function listNamedSessions() {
  const res = await pool.query('SELECT name, phone_number, webhook_url, status, created_at, updated_at FROM wa_sessions ORDER BY created_at ASC');
  return res.rows;
}

async function getNamedSession(name) {
  const res = await pool.query('SELECT name, phone_number, webhook_url, status, created_at, updated_at FROM wa_sessions WHERE name = $1', [name]);
  return res.rows[0] || null;
}

async function countNamedSessions() {
  const res = await pool.query('SELECT COUNT(*)::int AS n FROM wa_sessions');
  return res.rows[0].n;
}

// [PATCH] "default" always occupies one of the MAX_SESSIONS slots, so the
// named-session cap is MAX_SESSIONS - 1.
async function canCreateSession() {
  const max = setting.MAX_SESSIONS;
  const current = await countNamedSessions();
  return current < (max - 1);
}

async function createNamedSession({ name, webhookUrl }) {
  await pool.query(
    `INSERT INTO wa_sessions (name, webhook_url, status) VALUES ($1, $2, 'disconnected')`,
    [name, webhookUrl || null],
  );
}

async function updateNamedSession(name, { webhookUrl, status, phoneNumber }) {
  const sets = [];
  const vals = [];
  let i = 1;
  if (webhookUrl !== undefined)  { sets.push(`webhook_url = $${i++}`);  vals.push(webhookUrl); }
  if (status !== undefined)     { sets.push(`status = $${i++}`);       vals.push(status); }
  if (phoneNumber !== undefined) { sets.push(`phone_number = $${i++}`); vals.push(phoneNumber); }
  if (!sets.length) return;
  sets.push(`updated_at = now()`);
  vals.push(name);
  await pool.query(`UPDATE wa_sessions SET ${sets.join(', ')} WHERE name = $${i}`, vals);
}

async function deleteNamedSession(name) {
  await pool.query('DELETE FROM wa_sessions WHERE name = $1', [name]);
  await pool.query('DELETE FROM wa_auth_state WHERE session_name = $1', [name]);
}

module.exports = {
  DEFAULT_SESSION, isValidSessionName,
  listNamedSessions, getNamedSession, countNamedSessions, canCreateSession,
  createNamedSession, updateNamedSession, deleteNamedSession,
};
