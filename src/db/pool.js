'use strict';

// [PATCH] New file — optional Postgres pool + idempotent schema bootstrap.
// Everything here is a no-op when DATABASE_URL is unset, so the bot behaves
// exactly as before for anyone not using this feature.

const { Pool } = require('pg');
const chalk    = require('chalk');
const setting  = require('../../setting');

let pool = null;

if (setting.DATABASE_URL) {
  pool = new Pool({
    connectionString: setting.DATABASE_URL,
    ssl: { rejectUnauthorized: setting.DATABASE_SSL_REJECT_UNAUTHORIZED },
  });

  pool.on('error', err => {
    // Idle client errors (e.g. a dropped pooled connection) shouldn't crash
    // the whole process — just log and let the pool recover on next query.
    console.error(chalk.red('❌ Unexpected Postgres pool error:'), err.message);
  });
}

function isDbEnabled() { return !!pool; }

/**
 * initDb() — idempotent schema bootstrap. Safe to run on every boot/redeploy;
 * uses CREATE TABLE IF NOT EXISTS throughout, so it never duplicates or
 * errors on a table that already exists.
 *
 * Table roles:
 *   wa_auth_state          — Baileys auth/session state (replaces file-based
 *                             session storage when DB is active).
 *   chat_messages           — permanent raw message log, never pruned.
 *   chat_message_embeddings — long-term semantic retrieval store; schema is
 *                             owned here, but rows are populated/queried
 *                             externally (e.g. an n8n workflow), not by
 *                             this bot.
 *   chat_profiles           — compact, evolving per-chat profile summary;
 *                             same as above, populated externally.
 */
async function initDb() {
  if (!pool) {
    console.log(chalk.yellow('ℹ️  DATABASE_URL not set — running with file-based session only, no chat memory.'));
    return;
  }

  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector;');
  } catch (err) {
    console.warn(chalk.yellow('⚠️  Could not enable the pgvector extension (chat_message_embeddings may not be created):'), err.message);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wa_auth_state (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id           BIGSERIAL PRIMARY KEY,
      chat_id      TEXT NOT NULL,
      session_key  TEXT NOT NULL,
      message_id   TEXT,
      from_me      BOOLEAN NOT NULL DEFAULT false,
      role         TEXT NOT NULL,
      content      TEXT,
      message_type TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_key);');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_chat_messages_chat ON chat_messages(chat_id);');

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_message_embeddings (
        id         BIGSERIAL PRIMARY KEY,
        chat_id    TEXT NOT NULL,
        message_id TEXT,
        content    TEXT NOT NULL,
        embedding  VECTOR(1536),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_chat_embeddings_chat ON chat_message_embeddings(chat_id);');
  } catch (err) {
    console.warn(chalk.yellow('⚠️  Skipped chat_message_embeddings table (pgvector likely unavailable on this Postgres instance):'), err.message);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_profiles (
      chat_id         TEXT PRIMARY KEY,
      profile_summary TEXT,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  console.log(chalk.green('✅ Postgres schema ready (wa_auth_state, chat_messages, chat_message_embeddings, chat_profiles).'));
}

module.exports = { pool, initDb, isDbEnabled };
