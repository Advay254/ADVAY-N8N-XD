'use strict';

// Storage for the auto status schedule (table gw_auto_status, created
// automatically by src/db/schema.js). One row per received status per
// connection. Times are kept as timestamptz and exchanged as epoch ms.

const db = require('../db/pool');

const COLS = `status_id, poster, poster_phone, posted_at, due_at, state, reason, like_decision,
              like_due_at, viewed_at, liked_at, attempts, like_attempts, created_at, updated_at`;

const ms = (v) => (v ? new Date(v).getTime() : null);

function fromRow(r) {
  return {
    id: r.status_id, poster: r.poster, posterPhone: r.poster_phone || null,
    postedAt: ms(r.posted_at), dueAt: ms(r.due_at), state: r.state, reason: r.reason || null,
    likeDecision: r.like_decision === null || r.like_decision === undefined ? null : !!r.like_decision,
    likeDueAt: ms(r.like_due_at), viewedAt: ms(r.viewed_at), likedAt: ms(r.liked_at),
    attempts: r.attempts || 0, likeAttempts: r.like_attempts || 0,
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
  };
}

const iso = (t) => (t ? new Date(t).toISOString() : null);

// Rows posted within the keep window (48 hours), oldest first.
async function load(connId, keepMs) {
  const res = await db.query(
    `SELECT ${COLS} FROM gw_auto_status
      WHERE connection_id = $1 AND posted_at > now() - ($2::bigint * interval '1 millisecond')
      ORDER BY posted_at ASC`,
    [connId, keepMs],
  );
  return res.rows.map(fromRow);
}

async function save(connId, i) {
  await db.query(
    `INSERT INTO gw_auto_status (connection_id, status_id, poster, poster_phone, posted_at, due_at, state, reason,
        like_decision, like_due_at, viewed_at, liked_at, attempts, like_attempts, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     ON CONFLICT (connection_id, status_id) DO UPDATE SET
        due_at = EXCLUDED.due_at, state = EXCLUDED.state, reason = EXCLUDED.reason,
        like_decision = EXCLUDED.like_decision, like_due_at = EXCLUDED.like_due_at,
        viewed_at = EXCLUDED.viewed_at, liked_at = EXCLUDED.liked_at,
        attempts = EXCLUDED.attempts, like_attempts = EXCLUDED.like_attempts, updated_at = EXCLUDED.updated_at`,
    [connId, i.id, i.poster, i.posterPhone, iso(i.postedAt), iso(i.dueAt), i.state, i.reason ? String(i.reason).slice(0, 200) : null,
      i.likeDecision, iso(i.likeDueAt), iso(i.viewedAt), iso(i.likedAt), i.attempts || 0, i.likeAttempts || 0,
      iso(i.createdAt), iso(i.updatedAt)],
  );
}

// The short list of past automatic actions (kept 25 hours) used for the caps.
async function loadActions(connId, keepMs) {
  const res = await db.query(
    `SELECT kind, poster, at FROM gw_auto_actions
      WHERE connection_id = $1 AND at > now() - ($2::bigint * interval '1 millisecond') ORDER BY at ASC`,
    [connId, keepMs],
  );
  return res.rows.map(r => ({ kind: r.kind, key: r.poster, at: ms(r.at) }));
}
async function saveAction(connId, a) {
  await db.query('INSERT INTO gw_auto_actions (connection_id, kind, poster, at) VALUES ($1, $2, $3, $4)', [connId, a.kind, a.key, iso(a.at)]);
}

// Records older than the keep window are deleted (one connection, or all).
async function purge(connId, cutoffMs) {
  await db.query('DELETE FROM gw_auto_status WHERE connection_id = $1 AND posted_at < $2', [connId, iso(cutoffMs)]);
  await db.query('DELETE FROM gw_auto_actions WHERE connection_id = $1 AND at < $2', [connId, iso(cutoffMs)]);
}
async function purgeAll(cutoffMs) {
  await db.query('DELETE FROM gw_auto_status WHERE posted_at < $1', [iso(cutoffMs)]);
  await db.query('DELETE FROM gw_auto_actions WHERE at < $1', [iso(cutoffMs)]);
}

module.exports = { load, save, purge, purgeAll, loadActions, saveAction, fromRow };
