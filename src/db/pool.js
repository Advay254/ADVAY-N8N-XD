'use strict';

// [PATCH] Optional Postgres pool + bootstrap for wa_auth_state ONLY.
//
// Scope note: this bot is a WhatsApp <-> n8n gateway, not the AI agent or
// memory layer. Chat history and vector retrieval are owned entirely by
// n8n's own Postgres Chat Memory / PGVector Store nodes, which already
// create and manage their own tables (n8n_chat_histories, etc.) the first
// time they run — this file must not create, touch, or assume anything
// about those tables. The bot's only job here is keeping the WhatsApp
// session itself alive across restarts/redeploys.
//
// Everything below is a no-op when DATABASE_URL is unset, so the bot
// behaves exactly as before for anyone not using this feature.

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
 * initDb() — idempotent bootstrap for wa_auth_state only. Safe to run on
 * every boot/redeploy; CREATE TABLE IF NOT EXISTS never duplicates or
 * errors on a table that already exists.
 */
async function initDb() {
  if (!pool) {
    console.log(chalk.yellow('ℹ️  DATABASE_URL not set — running with file-based session only.'));
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wa_auth_state (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  console.log(chalk.green('✅ Postgres schema ready (wa_auth_state).'));
}

module.exports = { pool, initDb, isDbEnabled };
