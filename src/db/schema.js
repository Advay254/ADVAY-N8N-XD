'use strict';

// The schema creates itself on boot. There is no manual SQL and no manual
// migration step.
//
// Everything runs inside ONE transaction that first takes a Postgres advisory
// TRANSACTION lock, so two instances booting at the same time (which happens
// during every Render deploy) queue up instead of colliding. A transaction
// level lock is released automatically at COMMIT/ROLLBACK and, unlike a
// session level lock, it works through connection poolers.
//
// Tables use the gw_ prefix. Any old wa_ tables are ignored and never touched.
//
// To extend the schema in a later version, append statements to STATEMENTS.
// Every statement must be idempotent (IF NOT EXISTS).

const db     = require('./pool');
const crypto = require('../crypto');

const ADVISORY_LOCK_KEY = '7348291650318472'; // arbitrary constant, fits in bigint

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS gw_meta (
     key        TEXT PRIMARY KEY,
     value      TEXT NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  `CREATE TABLE IF NOT EXISTS gw_connections (
     id                 UUID PRIMARY KEY,
     name               TEXT NOT NULL,
     webhook_url        TEXT,
     webhook_secret_enc TEXT NOT NULL,
     api_key_hash       TEXT NOT NULL,
     phone_number       TEXT,
     status             TEXT NOT NULL DEFAULT 'disconnected',
     link_state         TEXT NOT NULL DEFAULT 'new' CHECK (link_state IN ('new', 'linked', 'unlinked')),
     linked_at          TIMESTAMPTZ,
     settings           JSONB NOT NULL DEFAULT '{}'::jsonb,
     created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS gw_connections_name_uq
     ON gw_connections (lower(name))`,

  `CREATE UNIQUE INDEX IF NOT EXISTS gw_connections_api_key_hash_uq
     ON gw_connections (api_key_hash)`,

  `CREATE TABLE IF NOT EXISTS gw_auth_state (
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     key           TEXT NOT NULL,
     value         TEXT NOT NULL,
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (connection_id, key)
   )`,

  `CREATE TABLE IF NOT EXISTS gw_leases (
     connection_id UUID PRIMARY KEY REFERENCES gw_connections(id) ON DELETE CASCADE,
     owner_id      TEXT NOT NULL,
     expires_at    TIMESTAMPTZ NOT NULL,
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  // v1.2.0: ban protection counters, known senders and pause state, one row
  // per connection. New table only; nothing existing is touched.
  `CREATE TABLE IF NOT EXISTS gw_safety_state (
     connection_id UUID PRIMARY KEY REFERENCES gw_connections(id) ON DELETE CASCADE,
     state         JSONB NOT NULL DEFAULT '{}'::jsonb,
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  // v1.2.1: automatic status viewing and liking. A new column with a safe
  // default (empty means every setting at its default, which is OFF) and one
  // new table for the schedule. Nothing existing is changed.
  `ALTER TABLE gw_connections ADD COLUMN IF NOT EXISTS auto_status JSONB NOT NULL DEFAULT '{}'::jsonb`,

  `CREATE TABLE IF NOT EXISTS gw_auto_status (
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     status_id     TEXT NOT NULL,
     poster        TEXT NOT NULL,
     poster_phone  TEXT,
     posted_at     TIMESTAMPTZ NOT NULL,
     due_at        TIMESTAMPTZ NOT NULL,
     state         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (state IN ('pending', 'viewed', 'liked', 'skipped', 'cancelled', 'failed')),
     reason        TEXT,
     like_decision BOOLEAN,
     like_due_at   TIMESTAMPTZ,
     viewed_at     TIMESTAMPTZ,
     liked_at      TIMESTAMPTZ,
     attempts      INTEGER NOT NULL DEFAULT 0,
     like_attempts INTEGER NOT NULL DEFAULT 0,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (connection_id, status_id)
   )`,

  `CREATE INDEX IF NOT EXISTS gw_auto_status_posted_idx ON gw_auto_status (connection_id, posted_at)`,

  // The short list of automatic actions of the last 25 hours (hourly and daily
  // caps, one like per person per 24 hours). Deleted after 25 hours.
  `CREATE TABLE IF NOT EXISTS gw_auto_actions (
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     kind          TEXT NOT NULL CHECK (kind IN ('view', 'like')),
     poster        TEXT NOT NULL,
     at            TIMESTAMPTZ NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS gw_auto_actions_at_idx ON gw_auto_actions (connection_id, at)`,

  // v1.5.1: optional message batching, per connection. A new column with a safe
  // default (empty means every setting at its default, which is OFF). Nothing
  // existing is changed.
  `ALTER TABLE gw_connections ADD COLUMN IF NOT EXISTS batching JSONB NOT NULL DEFAULT '{}'::jsonb`,

  // v1.5.2: human takeover. A new column with a safe default (empty means every
  // setting at its default, which is OFF; it also holds the human-only list) and
  // one new table for the pauses, so a redeploy does not wake the bot in the
  // middle of a human conversation. Nothing existing is changed.
  `ALTER TABLE gw_connections ADD COLUMN IF NOT EXISTS takeover JSONB NOT NULL DEFAULT '{}'::jsonb`,

  // created_at is when the row was last written (a new pause or an extension).
  // Rows are deleted when the pause has ended, and always 25 hours after created_at.
  `CREATE TABLE IF NOT EXISTS gw_chat_pauses (
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     chat_id       TEXT NOT NULL,
     paused_until  TIMESTAMPTZ NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     reason        TEXT,
     PRIMARY KEY (connection_id, chat_id)
   )`,

  // v1.5.3: chat history. A new column with a safe default (empty means OFF) and
  // one new table. Message text is stored encrypted. Rows are never older than 25
  // hours (the retention sweep) and at most 12 per chat (trimmed on every write).
  `ALTER TABLE gw_connections ADD COLUMN IF NOT EXISTS chat_history JSONB NOT NULL DEFAULT '{}'::jsonb`,
  `CREATE TABLE IF NOT EXISTS gw_chat_history (
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     chat_key      TEXT NOT NULL,
     message_id    TEXT NOT NULL,
     at            TIMESTAMPTZ NOT NULL,
     sender        TEXT NOT NULL,
     type          TEXT NOT NULL,
     text_enc      TEXT,
     quoted_id     TEXT,
     PRIMARY KEY (connection_id, message_id)
   )`,
  `CREATE INDEX IF NOT EXISTS gw_chat_history_chat_idx ON gw_chat_history (connection_id, chat_key, at)`,

  // v1.5.4: self-chat commands. A new column with a safe default (empty means OFF).
  // Nothing else is stored in the database for this feature.
  `ALTER TABLE gw_connections ADD COLUMN IF NOT EXISTS self_commands JSONB NOT NULL DEFAULT '{}'::jsonb`,

  // v1.6.0: S3 storage. One row per object kept in the bucket, so the gateway can delete each at its
  // expiry. No credentials or content are stored here (the S3 settings are in gw_meta).
  `CREATE TABLE IF NOT EXISTS gw_s3_objects (
     key         TEXT PRIMARY KEY,
     purpose     TEXT NOT NULL,
     size        BIGINT NOT NULL,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at  TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS gw_s3_objects_expires_idx ON gw_s3_objects (expires_at)`,

  // v1.6.1: view once capture. One row per kept item; the file itself (encrypted) is on the disk or in the
  // owner's S3 bucket. expires_at is the time sent plus 24 hours; the sweeper deletes file and row then.
  `CREATE TABLE IF NOT EXISTS gw_viewonce (
     id            TEXT PRIMARY KEY,
     connection_id UUID NOT NULL REFERENCES gw_connections(id) ON DELETE CASCADE,
     message_id    TEXT NOT NULL,
     kind          TEXT NOT NULL,
     mimetype      TEXT NOT NULL,
     size          BIGINT NOT NULL,
     caption       TEXT,
     sender_jid    TEXT NOT NULL,
     sender_name   TEXT,
     sender_phone  TEXT,
     chat_jid      TEXT NOT NULL,
     chat_name     TEXT,
     is_group      BOOLEAN NOT NULL DEFAULT false,
     sent_at       TIMESTAMPTZ NOT NULL,
     expires_at    TIMESTAMPTZ NOT NULL,
     storage       TEXT NOT NULL DEFAULT 'disk',
     s3_key        TEXT,
     thumb         BYTEA,
     UNIQUE (connection_id, message_id)
   )`,
  `CREATE INDEX IF NOT EXISTS gw_viewonce_list_idx ON gw_viewonce (connection_id, sent_at DESC)`,
  `CREATE INDEX IF NOT EXISTS gw_viewonce_expires_idx ON gw_viewonce (expires_at)`,
];

async function applySchema() {
  await db.withTransaction(async (client) => {
    await client.query("SET LOCAL statement_timeout = '30000'");
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [ADVISORY_LOCK_KEY]);
    for (const sql of STATEMENTS) {
      await client.query(sql);
    }
  });
}

// The encryption key is checked against a small encrypted marker stored in
// gw_meta. If the key was changed after data was written, every stored
// credential would be unreadable, so we refuse to run connections and report
// a clear reason instead of failing in confusing ways later.
const KEY_CHECK_AAD = 'gw|meta|key_check';

async function verifyEncryptionKey() {
  let res = await db.query(`SELECT value FROM gw_meta WHERE key = 'key_check'`);
  if (!res.rows.length) {
    const token = crypto.encrypt('gw-key-check-ok', KEY_CHECK_AAD);
    await db.query(
      `INSERT INTO gw_meta (key, value) VALUES ('key_check', $1) ON CONFLICT (key) DO NOTHING`,
      [token],
    );
    res = await db.query(`SELECT value FROM gw_meta WHERE key = 'key_check'`);
  }
  try {
    crypto.decrypt(res.rows[0].value, KEY_CHECK_AAD);
  } catch {
    const err = new Error('ENCRYPTION_KEY does not match the key this database was first used with.');
    err.code = 'ENCRYPTION_KEY_MISMATCH';
    throw err;
  }
}

module.exports = { applySchema, verifyEncryptionKey, STATEMENTS, ADVISORY_LOCK_KEY };
