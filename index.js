// ════════════════════════════════════════════════════════════
//  ADVIX-MD  —  WhatsApp ↔ n8n Gateway
// ════════════════════════════════════════════════════════════

const path    = require('path');
const fs      = require('fs-extra');
const chalk   = require('chalk');
const express = require('express');
const setting = require('./setting');
const { pool, initDb, isDbEnabled } = require('./src/db/pool'); // [PATCH]

const SESSION_DIR = path.join(__dirname, 'session');
const CREDS_PATH  = path.join(SESSION_DIR, 'creds.json');
const MEDIA_DIR   = path.join(__dirname, 'data', 'media');
const DATA_DIR    = path.join(__dirname, 'data');

fs.ensureDirSync(SESSION_DIR);
fs.ensureDirSync(MEDIA_DIR);
fs.ensureDirSync(DATA_DIR);

// ─── Seed session from SESSION_ID env var ───────────────────────────
// Accepts any prefix format:
//   starcore~<base64>  advix~<base64>  or bare base64
async function seedSession() {
  // [PATCH] DB-backed seeding path — only taken when DATABASE_URL is set.
  // Mirrors the exact same skip/seed/pairing-mode logic as the file-based
  // path below, just against wa_auth_state instead of creds.json.
  if (isDbEnabled()) {
    const existing = await pool.query('SELECT 1 FROM wa_auth_state WHERE key = $1', ['creds']);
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
      await pool.query(
        `INSERT INTO wa_auth_state (key, value, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (key) DO NOTHING`,
        ['creds', creds],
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
  app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'))); // [PATCH]

  // ── Public routes (no auth) ──────────────────────────────────────
  app.use('/',     require('./src/routes/session'));  // /health
  app.use('/',     require('./src/routes/pages'));    // [PATCH] / , /login , /dashboard
  app.use('/auth', require('./src/routes/auth'));     // [PATCH] login/logout/status
  app.use('/pair', require('./src/routes/pair'));     // /pair/code + /pair/session (dual-auth)

  // ── Protected routes (X-API-Key OR admin dashboard session) ─────
  const { requireAdminOrApiKey } = require('./src/middleware'); // [PATCH]
  const { apiRateLimit }   = require('./src/rateLimiter');
  app.use('/send',     requireAdminOrApiKey, apiRateLimit, require('./src/routes/send'));
  app.use('/chats',    requireAdminOrApiKey, apiRateLimit, require('./src/routes/chats'));
  app.use('/contacts', requireAdminOrApiKey, apiRateLimit, require('./src/routes/contacts'));
  app.use('/groups',   requireAdminOrApiKey, apiRateLimit, require('./src/routes/groups'));
  app.use('/status',   requireAdminOrApiKey, apiRateLimit, require('./src/routes/status'));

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
  await initDb();      // [PATCH] no-op when DATABASE_URL is unset
  await seedSession();

  const app  = buildApp();
  const PORT = setting.PORT;

  app.listen(PORT, () => {
    console.log(chalk.green(`🚀 ADVIX-MD API listening on port ${PORT}`));
    console.log(chalk.cyan(`   Base URL : ${setting.BASE_URL}`));
    console.log(chalk.cyan(`   Dashboard: ${setting.BASE_URL}/dashboard`));
    console.log(chalk.cyan(`   Webhook  : ${setting.WEBHOOK_URL || '(not set)'}`));
  });

  const { connectToWhatsApp } = require('./src/connection');
  await connectToWhatsApp();
}

main().catch(err => {
  console.error(chalk.red('Fatal startup error:'), err);
  process.exit(1);
});

process.on('uncaughtException',  err => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', err => console.error('Unhandled Rejection:', err));
