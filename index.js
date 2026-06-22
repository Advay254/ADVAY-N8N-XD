// ════════════════════════════════════════════════════════════
//  ADVIX-MD  —  WhatsApp ↔ n8n Gateway
//  Entry point: seeds session, starts Express, starts Baileys
// ════════════════════════════════════════════════════════════

const path    = require('path');
const fs      = require('fs-extra');
const chalk   = require('chalk');
const express = require('express');
const setting = require('./setting');

const SESSION_DIR = path.join(__dirname, 'session');
const CREDS_PATH  = path.join(SESSION_DIR, 'creds.json');
const MEDIA_DIR   = path.join(__dirname, 'data', 'media');
const DATA_DIR    = path.join(__dirname, 'data');

fs.ensureDirSync(SESSION_DIR);
fs.ensureDirSync(MEDIA_DIR);
fs.ensureDirSync(DATA_DIR);

// ─── Seed session from SESSION_ID env var ───────────────────────────
// Accepts any pairing-site format:
//   starcore~<base64>   ← starcore-pair.vercel.app
//   advix~<base64>      ← our own format
//   <bare base64>       ← no prefix at all
//
// All formats decode to the same Baileys creds.json content.
async function seedSession() {
  if (fs.existsSync(CREDS_PATH)) {
    console.log(chalk.blue('ℹ️  Session file exists — skipping seed.'));
    return;
  }

  if (!setting.SESSION_ID) {
    console.log(chalk.yellow('⚠️  No SESSION_ID set.'));
    console.log(chalk.cyan('   Generate one at https://starcore-pair.vercel.app'));
    console.log(chalk.cyan('   then set SESSION_ID=starcore~xxxxx in your env vars.'));
    return;
  }

  try {
    // Strip any PREFIX~ part — everything after the first ~ is the base64
    const base64 = setting.SESSION_ID.includes('~')
      ? setting.SESSION_ID.split('~').slice(1).join('~')
      : setting.SESSION_ID;

    const credsJson = Buffer.from(base64, 'base64').toString('utf8');

    // Validate it's real JSON before writing
    JSON.parse(credsJson);

    await fs.writeFile(CREDS_PATH, credsJson, 'utf8');
    console.log(chalk.green('✅ Session seeded from SESSION_ID.'));
  } catch (err) {
    console.error(chalk.red('❌ Failed to decode SESSION_ID:'), err.message);
    console.error(chalk.red('   Make sure you copied the full value including the prefix (e.g. starcore~...).'));
    process.exit(1);
  }
}

// ─── Build Express app ──────────────────────────────────────────────
function buildApp() {
  const app = express();

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // Serve downloaded media files publicly
  app.use('/media', express.static(MEDIA_DIR));

  // Public routes (no auth)
  app.use('/', require('./src/routes/session'));

  // Protected routes (require X-API-Key header)
  const { authMiddleware } = require('./src/middleware');
  app.use('/pair',     authMiddleware, require('./src/routes/pair'));
  app.use('/send',     authMiddleware, require('./src/routes/send'));
  app.use('/chats',    authMiddleware, require('./src/routes/chats'));
  app.use('/contacts', authMiddleware, require('./src/routes/contacts'));
  app.use('/groups',   authMiddleware, require('./src/routes/groups'));
  app.use('/status',   authMiddleware, require('./src/routes/status'));

  // 404
  app.use((req, res) => {
    res.status(404).json({ success: false, error: 'Endpoint not found.' });
  });

  // Global error handler
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(chalk.red('Express error:'), err.message);
    res.status(500).json({ success: false, error: err.message || 'Internal server error.' });
  });

  return app;
}

// ─── Main ────────────────────────────────────────────────────────────
async function main() {
  await seedSession();

  const app  = buildApp();
  const PORT = setting.PORT;

  app.listen(PORT, () => {
    console.log(chalk.green(`🚀 ADVIX-MD API listening on port ${PORT}`));
    console.log(chalk.cyan(`   Base URL : ${setting.BASE_URL}`));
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
