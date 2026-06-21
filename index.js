// ════════════════════════════════════════════════════════════
//  ADVIX-MD  —  WhatsApp ↔ n8n Gateway
//  Entry point: seeds session, starts Express, starts Baileys
// ════════════════════════════════════════════════════════════

const path    = require('path');
const fs      = require('fs-extra');
const chalk   = require('chalk');
const express = require('express');
const setting = require('./setting');

const SESSION_DIR  = path.join(__dirname, 'session');
const CREDS_PATH   = path.join(SESSION_DIR, 'creds.json');
const MEDIA_DIR    = path.join(__dirname, 'data', 'media');
const DATA_DIR     = path.join(__dirname, 'data');

// ─── Ensure required directories exist ──────────────────────────────
fs.ensureDirSync(SESSION_DIR);
fs.ensureDirSync(MEDIA_DIR);
fs.ensureDirSync(DATA_DIR);

// ─── Seed session from SESSION_ID env var ───────────────────────────
// On first run (no creds.json), decode SESSION_ID → write creds.json.
// On subsequent runs, creds.json already exists and is used directly.
async function seedSession() {
  if (fs.existsSync(CREDS_PATH)) {
    console.log(chalk.blue('ℹ️  Session file exists — skipping seed.'));
    return;
  }

  if (!setting.SESSION_ID) {
    console.log(chalk.yellow('⚠️  No SESSION_ID set — running in pairing mode.'));
    console.log(chalk.cyan(`   → Call GET ${setting.BASE_URL}/pair/code?phone=YOUR_NUMBER to pair.`));
    return;
  }

  const PREFIX = 'advix~';
  if (!setting.SESSION_ID.startsWith(PREFIX)) {
    console.error(chalk.red(`❌ SESSION_ID must start with "${PREFIX}"`));
    process.exit(1);
  }

  try {
    const base64 = setting.SESSION_ID.slice(PREFIX.length);
    const json   = Buffer.from(base64, 'base64').toString('utf8');

    // Validate JSON before writing — catches corrupt/truncated SESSION_IDs
    JSON.parse(json);

    await fs.writeFile(CREDS_PATH, json, 'utf8');
    console.log(chalk.green('✅ Session seeded from SESSION_ID.'));
  } catch (err) {
    console.error(chalk.red('❌ Failed to seed session:'), err.message);
    process.exit(1);
  }
}

// ─── Build Express app ──────────────────────────────────────────────
function buildApp() {
  const app = express();

  // Body parsers — allow up to 25 MB JSON (for base64 media payloads from n8n)
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // Serve downloaded media files publicly so n8n can fetch them
  app.use('/media', express.static(MEDIA_DIR));

  // ── Public routes (no auth) ──────────────────────────────────────
  app.use('/', require('./src/routes/session'));

  // ── Protected routes (require X-API-Key header) ──────────────────
  const { authMiddleware } = require('./src/middleware');

  // /pair  — number-based pairing + session export (no WA connection required)
  app.use('/pair',     authMiddleware, require('./src/routes/pair'));

  app.use('/send',     authMiddleware, require('./src/routes/send'));
  app.use('/chats',    authMiddleware, require('./src/routes/chats'));
  app.use('/contacts', authMiddleware, require('./src/routes/contacts'));
  app.use('/groups',   authMiddleware, require('./src/routes/groups'));
  app.use('/status',   authMiddleware, require('./src/routes/status'));

  // ── 404 handler ──────────────────────────────────────────────────
  app.use((req, res) => {
    res.status(404).json({ success: false, error: 'Endpoint not found.' });
  });

  // ── Global error handler ─────────────────────────────────────────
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

  // Start WhatsApp connection after Express is up
  const { connectToWhatsApp } = require('./src/connection');
  await connectToWhatsApp();
}

main().catch(err => {
  console.error(chalk.red('Fatal startup error:'), err);
  process.exit(1);
});

// ─── Process-level safety nets ───────────────────────────────────────
process.on('uncaughtException',  err  => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', err  => console.error('Unhandled Rejection:', err));
