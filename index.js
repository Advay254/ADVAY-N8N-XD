'use strict';

// ADVIX-MD: WhatsApp to HTTP gateway.
//
// Startup order matters:
//   1. Validate configuration (ENCRYPTION_KEY must be present and strong).
//   2. Start listening IMMEDIATELY, so Render's health check passes.
//   3. Connect to the database in the background, with retries.
//   4. Once the database is ready, start the connection supervisor, which
//      reconnects every linked connection this instance holds the lease for.

const path    = require('path');
const fs      = require('fs-extra');
const express = require('express');

const setting = require('./setting');
const log     = require('./src/log');
const appCrypto = require('./src/crypto');

// ── 1. Configuration ────────────────────────────────────────────────
if (setting.CONFIG_ERRORS.length) {
  for (const e of setting.CONFIG_ERRORS) console.error(`CONFIGURATION ERROR: ${e}`);
  process.exit(1);
}
try {
  appCrypto.init();
} catch (err) {
  console.error(`CONFIGURATION ERROR: ${err.message}`);
  console.error('Generate a value with:  openssl rand -hex 32   (see README, "Environment variables").');
  process.exit(1);
}
if (setting.ADMIN_PASSWORD) log.registerSecret(setting.ADMIN_PASSWORD);

const db  = require('./src/db/pool');
const { stopAll, startSupervisor } = require('./src/connection');

const MEDIA_DIR = path.join(__dirname, 'data', 'media');
fs.ensureDirSync(MEDIA_DIR);

function buildApp() {
  const app = express();
  app.set('trust proxy', 1); // Render terminates TLS in front of us; makes req.ip the real client

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));
  app.use('/media',  express.static(MEDIA_DIR));
  app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));

  // ── Public ───────────────────────────────────────────────────────
  const { healthRouter, sessionRouter } = require('./src/routes/session');
  app.use('/',     healthRouter);                    // GET /health
  app.use('/',     require('./src/routes/pages'));   // / , /login , /dashboard
  app.use('/auth', require('./src/routes/auth'));    // login/logout/status

  // ── Connection-scoped routes ─────────────────────────────────────
  // Each is reachable two ways:
  //   /send ...                 with a connection's X-API-Key
  //   /sessions/:name/send ...  with the dashboard login, naming the connection
  const { connectionAuth } = require('./src/middleware');
  const { apiRateLimit }   = require('./src/rateLimiter');
  const pairRouter     = require('./src/routes/pair');
  const sendRouter     = require('./src/routes/send');
  const chatsRouter    = require('./src/routes/chats');
  const contactsRouter = require('./src/routes/contacts');
  const groupsRouter   = require('./src/routes/groups');
  const statusRouter   = require('./src/routes/status');

  // Management of the connections themselves (admin login only). Mounted
  // before the mirrors; it only answers its own few paths and passes the rest on.
  app.use('/sessions', require('./src/routes/sessions'));

  const scoped = [
    ['session', sessionRouter],
    ['send',    sendRouter],
    ['chats',   chatsRouter],
    ['contacts', contactsRouter],
    ['groups',  groupsRouter],
    ['status',  statusRouter],
  ];
  for (const [name, router] of scoped) {
    app.use(`/${name}`,                connectionAuth, apiRateLimit, router);
    app.use(`/sessions/:name/${name}`, connectionAuth, apiRateLimit, router);
  }
  // pair.js authenticates inside, because GET /pair is a public redirect.
  app.use('/pair',                pairRouter);
  app.use('/sessions/:name/pair', pairRouter);

  app.use((req, res) => res.status(404).json({ success: false, error: 'Endpoint not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err && (err.statusCode || err.status);
    if (status && status >= 400 && status < 500) {
      return res.status(status).json({ success: false, error: err.message || 'Bad request.' });
    }
    log.error('Unhandled request error', { path: req.path, message: err && err.message });
    res.status(500).json({ success: false, error: 'Internal server error.' });
  });

  return app;
}

// ── 2. Listen immediately ───────────────────────────────────────────
const app    = buildApp();
const server = app.listen(setting.PORT, () => {
  log.info(`Listening on port ${setting.PORT}.`);
  // Make sure the operator sees one line even at the default warn level.
  console.log(`ADVIX-MD listening on port ${setting.PORT}. Dashboard: ${setting.BASE_URL}/dashboard`);
});
// Longer than Render's proxy keep-alive, to avoid sporadic 502s on reused connections.
server.keepAliveTimeout = 120_000;
server.headersTimeout   = 125_000;

// ── 3 and 4. Database in the background, then the supervisor ────────
db.events.once('ready', () => startSupervisor());
db.start();

// ── Graceful shutdown ───────────────────────────────────────────────
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down.`);
  const force = setTimeout(() => { console.error('Shutdown took too long; exiting.'); process.exit(1); }, 25_000);
  if (force.unref) force.unref();
  try {
    await new Promise(resolve => {
      server.close(() => resolve());          // stop accepting new connections
      if (server.closeIdleConnections) server.closeIdleConnections();
      setTimeout(resolve, 3_000);             // do not wait on lingering keep-alives
    });
    await stopAll();                           // sockets closed without logout, queues flushed, leases released
    await db.stop();                           // end the pool
  } catch (err) {
    console.error('Error during shutdown:', err && err.message);
  }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// Nothing a socket, a webhook receiver or the database does may crash the process.
process.on('uncaughtException',  err => log.error('Uncaught exception',  { message: err && err.message, stack: err && err.stack && err.stack.split('\n').slice(0, 4).join(' | ') }));
process.on('unhandledRejection', err => log.error('Unhandled rejection', { message: err && err.message }));
