'use strict';

// Installed before anything else is loaded: keeps Signal session material (private keys)
// out of the console. See src/consoleFilter.js.
require('./src/consoleFilter').install();

// ADVIX-MD: WhatsApp to HTTP gateway.
//
// Startup order matters:
//   1. Validate configuration (ENCRYPTION_KEY must be present and strong),
//      hash the admin password.
//   2. Start listening IMMEDIATELY, so Render's health check passes.
//   3. Connect to the database in the background, with retries.
//   4. Once the database is ready, start the connection supervisor, which
//      reconnects every linked connection this instance holds the lease for.

const path    = require('path');
const express = require('express');

const setting   = require('./setting');
const log       = require('./src/log');
const appCrypto = require('./src/crypto');
const adminAuth = require('./src/adminAuth');

// ── 1. Configuration ────────────────────────────────────────────────────────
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
adminAuth.init();   // hashes the password; the plain value is then dropped from memory
if (setting.ADMIN_PATH_ADJUSTED) log.warn('ADMIN_PATH contained "." or ".." segments; they were renamed because browsers would collapse them.');

const db  = require('./src/db/pool');
const { stopAll, startSupervisor } = require('./src/connection');
const { securityHeaders, csrfGuard } = require('./src/security');
const { serveMedia } = require('./src/media');

const BASE = setting.ADMIN_BASE;
const PUBLIC_DIR = path.join(__dirname, 'public');

// Runs `router` for requests under the admin base path only, with the base
// stripped. The prefix is compared as plain text, so ADMIN_PATH can contain
// any characters. With no ADMIN_PATH the router simply answers at the root.
function mountAtAdminBase(router) {
  if (!BASE) return router;
  return (req, res, next) => {
    const p = req.path;
    if (p !== BASE && !p.startsWith(BASE + '/')) return next();
    const original = req.url;
    req.url = original.slice(BASE.length) || '/';
    router(req, res, (err) => { req.url = original; next(err); });
  };
}

function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render terminates TLS in front of us; makes req.ip and req.secure real

  app.use(securityHeaders);

  // Small bodies everywhere. File uploads are multipart and are handled (with a
  // per-connection limit) inside the routes that accept files.
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  // State-changing requests that rely on the browser cookie need the custom
  // header (and a matching Origin when the browser sends one).
  app.use(csrfGuard);

  // ── Public ────────────────────────────────────────────────────────────────
  app.use('/', require('./src/routes/landing'));      // public landing page and its three asset files
  const { healthRouter, sessionRouter } = require('./src/routes/session');
  app.use('/', healthRouter);                         // GET /health
  app.get('/media/:name', serveMedia);                // signed, expiring links only

  // ── Admin: login page, dashboard, static files, auth API ─────────
  const admin = express.Router();
  admin.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), { index: false, dotfiles: 'ignore', maxAge: 0, etag: true, lastModified: true }));
  admin.use('/auth', require('./src/routes/auth'));
  admin.use('/', require('./src/routes/pages'));
  app.use(mountAtAdminBase(admin));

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
  const safetyRouter   = require('./src/routes/safety');
  const autoStatusRouter = require('./src/routes/autostatus');
  const batchingRouter   = require('./src/routes/batching');
  const takeoverRouter   = require('./src/routes/takeover');
  const historyRouter    = require('./src/routes/history');
  const selfcmdRouter    = require('./src/routes/selfcmd');
  const sessionRepairRouter = require('./src/routes/sessionRepair');

  // Management of the connections themselves (admin login only). Mounted
  // before the mirrors; it only answers its own few paths and passes the rest on.
  app.use('/sessions', require('./src/routes/sessions'));
  app.use('/settings', require('./src/routes/settings'));   // global settings (admin login only)

  const scoped = [
    ['session', sessionRouter],
    ['send',    sendRouter],
    ['chats',   chatsRouter],
    ['contacts', contactsRouter],
    ['groups',  groupsRouter],
    ['status',  statusRouter],
    ['safety',  safetyRouter],
    ['activity', safetyRouter.activityRouter],
    ['deliveries', require('./src/routes/deliveries')],
    ['autostatus', autoStatusRouter],
    ['batching', batchingRouter],
    ['takeover', takeoverRouter],
    ['history', historyRouter],
    ['selfcmd', selfcmdRouter],
    ['session-repair', sessionRepairRouter],
    ['viewonce', require('./src/routes/viewonce')],
  ];
  // Send routes accept an Idempotency-Key (duplicate send protection, implemented once).
  const idempotent = require('./src/idempotency').middleware;
  const SENDING = new Set(['send', 'status']);
  for (const [name, router] of scoped) {
    const gate = SENDING.has(name) ? [connectionAuth, apiRateLimit, idempotent] : [connectionAuth, apiRateLimit];
    app.use(`/${name}`,                ...gate, router);
    app.use(`/sessions/:name/${name}`, ...gate, router);
  }
  // pair.js authenticates inside each route.
  app.use('/pair',                pairRouter);
  app.use('/sessions/:name/pair', pairRouter);

  app.use((req, res) => res.status(404).json({ success: false, error: 'Endpoint not found.' }));

  // Errors never expose internal messages, paths or stack traces.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return req.socket.destroy();
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ success: false, error: 'The request body is not valid JSON.' });
    if (err && err.type === 'entity.too.large')    return res.status(413).json({ success: false, error: 'The request body is too large.' });
    const status = err && (err.statusCode || err.status);
    if (err && err.expose && status) return res.status(status).json({ success: false, error: err.message });
    if (status && status >= 400 && status < 500) return res.status(status).json({ success: false, error: 'The request was rejected.' });
    log.error('Unhandled request error', { method: req.method, message: err && err.message });
    res.status(500).json({ success: false, error: 'Internal server error.' });
  });

  return app;
}

// ── 2. Listen immediately ────────────────────────────────────────────────────────
const app    = buildApp();
const server = app.listen(setting.PORT, () => {
  log.info(`Listening on port ${setting.PORT}.`);
  // Print the dashboard address only when no custom path is set, so a private
  // ADMIN_PATH never ends up in the logs.
  console.log(`Server listening on port ${setting.PORT}.${BASE ? '' : ` Dashboard: ${setting.BASE_URL}/dashboard`}`);
});
// Longer than Render's proxy keep-alive, to avoid sporadic 502s on reused connections.
server.keepAliveTimeout = 120_000;
server.headersTimeout   = 125_000;

// ── 3 and 4. Database in the background, then the supervisor ─────────────────
db.events.once('ready', () => startSupervisor());
db.start();
require('./src/retention').start();   // hourly retention sweep, also once now

// ── Graceful shutdown ────────────────────────────────────────────────────────────
let shuttingDown = false;
async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutting down (${reason}).`);
  const force = setTimeout(() => { console.error('Shutdown took too long; exiting.'); process.exit(exitCode || 1); }, exitCode ? 10_000 : 25_000);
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
  process.exit(exitCode);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// A fatal error is logged and the process exits (after a short, clean
// shutdown) so Render restarts it in a known-good state. Errors are not
// swallowed.
function fatal(kind, err) {
  log.error(`Fatal ${kind}; exiting so the platform can restart the process.`, {
    message: err && err.message,
    stack: err && err.stack ? String(err.stack).split('\n').slice(0, 6).join(' | ') : undefined,
  });
  shutdown(kind, 1);
}
process.on('uncaughtException',  (err) => fatal('uncaughtException', err));
process.on('unhandledRejection', (err) => fatal('unhandledRejection', err));
