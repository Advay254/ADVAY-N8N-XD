'use strict';

// [PATCH] Optional Postgres pool + bootstrap for wa_auth_state + wa_sessions.
//
// Scope note: this bot is a WhatsApp <-> n8n gateway, not the AI agent or
// memory layer. Chat history and vector retrieval are owned entirely by
// n8n's own Postgres Chat Memory / PGVector Store nodes — this file must
// not create, touch, or assume anything about those tables.
//
// [PATCH] Multi-session support: wa_auth_state is now keyed per session
// (session_name, key) instead of just (key), so multiple WhatsApp accounts
// can each keep fully isolated Baileys credentials in the same table.
// wa_sessions holds the session registry itself — name, phone number,
// per-session webhook URL, and status. The single "default" session (the
// one driven by SESSION_ID/WEBHOOK_URL env vars) always works with zero
// DB, exactly as before; DATABASE_URL only becomes required the moment a
// second session is added via the dashboard.
//
// Everything below is a no-op when DATABASE_URL is unset.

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
 * initDb() — idempotent bootstrap. Safe to run on every boot/redeploy.
 */
async function initDb() {
  if (!pool) {
    console.log(chalk.yellow('ℹ️  DATABASE_URL not set — running with a single, file-based session only.'));
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wa_auth_state (
      key        TEXT NOT NULL,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // [PATCH] Migrate wa_auth_state to a per-session composite key. Existing
  // single-session installs get session_name='default' on every existing
  // row, which is exactly the session name the "default" env-based session
  // uses — so this is a no-op in effect for anyone already running.
  await pool.query(`ALTER TABLE wa_auth_state ADD COLUMN IF NOT EXISTS session_name TEXT NOT NULL DEFAULT 'default';`);
  await pool.query(`ALTER TABLE wa_auth_state DROP CONSTRAINT IF EXISTS wa_auth_state_pkey;`);
  await pool.query(`ALTER TABLE wa_auth_state ADD CONSTRAINT wa_auth_state_pkey PRIMARY KEY (session_name, key);`);

  // [PATCH] Session registry — one row per additional named session.
  // The "default" session is env-driven and deliberately NOT stored here.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wa_sessions (
      name         TEXT PRIMARY KEY,
      phone_number TEXT,
      webhook_url  TEXT,
      status       TEXT NOT NULL DEFAULT 'disconnected',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  console.log(chalk.green('✅ Postgres schema ready (wa_auth_state, wa_sessions).'));
}

module.exports = { pool, initDb, isDbEnabled };
