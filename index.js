// ════════════════════════════════════════════════════════════
//  ADVIX-MD  —  WhatsApp ↔ n8n Gateway
// ════════════════════════════════════════════════════════════

const path    = require('path');
const fs      = require('fs-extra');
const chalk   = require('chalk');
const express = require('express');
const setting = require('./setting');
const { pool, initDb, isDbEnabled } = require('./src/db/pool');

const SESSION_DIR = path.join(__dirname, 'session');
const CREDS_PATH  = path.join(SESSION_DIR, 'creds.json');
const MEDIA_DIR   = path.join(__dirname, 'data', 'media');
const DATA_DIR    = path.join(__dirname, 'data');

fs.ensureDirSync(SESSION_DIR);
fs.ensureDirSync(MEDIA_DIR);
fs.ensureDirSync(DATA_DIR);

// ─── Seed session from SESSION_ID env var ───────────────────────────
// This only ever seeds the "default" session — named sessions are always
// paired fresh through the dashboard, never seeded from an env var.
// Accepts any prefix format:
//   starcore~<base64>  advix~<base64>  or bare base64
async function seedSession() {
  // DB-backed seeding path — only taken when DATABASE_URL is set. Mirrors
  // the exact same skip/seed/pairing-mode logic as the file-based path
  // below, just against wa_auth_state instead of creds.json.
  if (isDbEnabled()) {
    // [PATCH] Scoped to session_name='default' — unscoped, this would have
    // incorrectly matched ANY session's creds row (e.g. a named session's),
    // wrongly skipping the seed for a genuinely-unseeded default session.
    const existing = await pool.query(
      'SELECT 1 FROM wa_auth_state WHERE session_name = $1 AND key = $2',
      ['default', 'creds'],
    );
    if (existing.rows.length) {
      console.log(chalk.blue('ℹ️  Postgres session already present — skipping seed.'));
      return;
    }

    if (!setting.SESSION_ID) {
      console.log(chalk.yellow('⚠️  No SESSION_ID set — running in pairing mode.'));
      console.log(chalk.cyan(`   Open ${setting.BASE_URL}/dashboard (log in) to link your number.`));
      return;
    }

    try {
      const base64    = setting.SESSION_ID.includes('~')
        ? setting.SESSION_ID.split('~').slice(1).join('~')
        : setting.SESSION_ID;
      const credsJson = Buffer.from(base64, 'base64').toString('utf8');
      const creds     = JSON.parse(credsJson); // validate + parse
      // [PATCH] ON CONFLICT target updated to the new composite primary key
      // (session_name, key) — the old ON CONFLICT (key) would throw
      // "no unique or exclusion constraint matching" now that key alone
      // isn't unique across sessions.
      await pool.query(
        `INSERT INTO wa_auth_state (session_name, key, value, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (session_name, key) DO NOTHING`,
        ['default', 'creds', creds],
      );
      console.log(chalk.green('✅ Session seeded into Postgres from SESSION_ID.'));
    } catch (err) {
      console.error(chalk.red('❌ Failed to decode SESSION_ID:'), err.message);
      process.exit(1);
    }
    return;
  }

  // ── Original file-based path — unchanged, used whenever DATABASE_URL is unset ──
  if (fs.existsSync(CREDS_PATH)) {
    console.log(chalk.blue('ℹ️  Session file exists — skipping seed.'));
    return;
  }

  if (!setting.SESSION_ID) {
    console.log(chalk.yellow('⚠️  No SESSION_ID set — running in pairing mode.'));
    console.log(chalk.cyan(`   Open ${setting.BASE_URL}/dashboard (log in) to link your number.`));
    return;
  }

  try {
    const base64    = setting.SESSION_ID.includes('~')
      ? setting.SESSION_ID.split('~').slice(1).join('~')
      : setting.SESSION_ID;
    const credsJson = Buffer.from(base64, 'base64').toString('utf8');
    JSON.parse(credsJson); // validate
    await fs.writeFile(CREDS_PATH, credsJson, 'utf8');
    console.log(chalk.green('✅ Session seeded from SESSION_ID.'));
  } catch (err) {
    console.error(chalk.red('❌ Failed to decode SESSION_ID:'), err.message);
    process.exit(1);
  }
}

// ─── Build Express app ──────────────────────────────────────────────
function buildApp() {
  const app = express();

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));
  app.use('/media',  express.static(MEDIA_DIR));
  app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));

  // ── Public routes (no auth) ──────────────────────────────────────
  app.use('/',     require('./src/routes/session'));  // /health, /session, /session/logout, /session/save (default only)
  app.use('/',     require('./src/routes/pages'));    // / , /login , /dashboard
  app.use('/auth', require('./src/routes/auth'));     // login/logout/status

  // ── Protected routes (X-API-Key OR admin dashboard session) ─────
  const { requireAdminOrApiKey } = require('./src/middleware');
  const { apiRateLimit }   = require('./src/rateLimiter');

  // [PATCH] Multi-session: each of these route modules is session-aware
  // internally (reads req.sessionName, defaulting to 'default' when no
  // :name param is present) — so the exact same router instance is safe
  // to mount at both the original unscoped path (existing n8n workflows
  // keep working, completely unchanged) and the new /sessions/:name path
  // (any additional session).
  const pairRouter     = require('./src/routes/pair');
  const sendRouter     = require('./src/routes/send');
  const chatsRouter    = require('./src/routes/chats');
  const contactsRouter = require('./src/routes/contacts');
  const groupsRouter   = require('./src/routes/groups');
  const statusRouter   = require('./src/routes/status');

  app.use('/pair',     pairRouter); // dual-auth internally, unchanged
  app.use('/send',     requireAdminOrApiKey, apiRateLimit, sendRouter);
  app.use('/chats',    requireAdminOrApiKey, apiRateLimit, chatsRouter);
  app.use('/contacts', requireAdminOrApiKey, apiRateLimit, contactsRouter);
  app.use('/groups',   requireAdminOrApiKey, apiRateLimit, groupsRouter);
  app.use('/status',   requireAdminOrApiKey, apiRateLimit, statusRouter);

  // [PATCH] Session registry (list/create/update/delete named sessions).
  app.use('/sessions', requireAdminOrApiKey, require('./src/routes/sessions'));

  // [PATCH] Session-scoped mirrors of every route above, for any named
  // session beyond "default". Same routers, same behavior, just reachable
  // under /sessions/:name/... this time.
  app.use('/sessions/:name/pair',     pairRouter);
  app.use('/sessions/:name/send',     requireAdminOrApiKey, apiRateLimit, sendRouter);
  app.use('/sessions/:name/chats',    requireAdminOrApiKey, apiRateLimit, chatsRouter);
  app.use('/sessions/:name/contacts', requireAdminOrApiKey, apiRateLimit, contactsRouter);
  app.use('/sessions/:name/groups',   requireAdminOrApiKey, apiRateLimit, groupsRouter);
  app.use('/sessions/:name/status',   requireAdminOrApiKey, apiRateLimit, statusRouter);

  app.use((req, res) => res.status(404).json({ success: false, error: 'Endpoint not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(chalk.red('Express error:'), err.message);
    res.status(500).json({ success: false, error: err.message || 'Internal server error.' });
  });

  return app;
}

// ─── Main ────────────────────────────────────────────────────────────
async function main() {
  await initDb();      // no-op when DATABASE_URL is unset
  await seedSession();

  const app  = buildApp();
  const PORT = setting.PORT;

  app.listen(PORT, () => {
    console.log(chalk.green(`🚀 ADVIX-MD API listening on port ${PORT}`));
    console.log(chalk.cyan(`   Base URL : ${setting.BASE_URL}`));
    console.log(chalk.cyan(`   Dashboard: ${setting.BASE_URL}/dashboard`));
    console.log(chalk.cyan(`   Webhook  : ${setting.WEBHOOK_URL || '(not set)'}`));
    console.log(chalk.cyan(`   Sessions : max ${setting.MAX_SESSIONS} (including default)`));
  });

  // [PATCH] Connects "default" as always, plus reconnects every already-
  // paired named session. Sessions registered but never paired are left
  // alone until an admin starts pairing for them from the dashboard.
  const { connectAllKnownSessions } = require('./src/connection');
  await connectAllKnownSessions();
}

main().catch(err => {
  console.error(chalk.red('Fatal startup error:'), err);
  process.exit(1);
});

process.on('uncaughtException',  err => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', err => console.error('Unhandled Rejection:', err));
