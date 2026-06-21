'use strict';

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');

const pino      = require('pino');
const NodeCache = require('node-cache');
const path      = require('path');
const chalk     = require('chalk');

const { handleEvents }            = require('./handler');
const { bindToSock, getMessage }  = require('./store');
const setting                     = require('../setting');

const SESSION_DIR        = path.join(__dirname, '../session');
const msgRetryCache      = new NodeCache();
const MAX_RECONNECT      = 10;

// ─── Shared mutable state (module singleton) ─────────────────────────
const state = {
  sock:             null,
  status:           'disconnected',   // 'connecting' | 'connected' | 'disconnected' | 'qr'
  user:             null,             // { id, name, phone }
  qr:               null,             // raw QR string (only set while waiting for scan)
  reconnectCount:   0,
};

// ─── Public accessors ────────────────────────────────────────────────
function getSock()              { return state.sock; }
function getConnectionStatus()  { return { status: state.status, user: state.user, qr: state.qr }; }

// ─── Main connection function ─────────────────────────────────────────
async function connectToWhatsApp() {
  state.status = 'connecting';
  console.log(chalk.blue('🔄 Connecting to WhatsApp…'));

  const { version }              = await fetchLatestBaileysVersion();
  const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);

  const silentLogger = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    logger:                   silentLogger,
    // printQRInTerminal is always false — pairing is done via
    // GET /pair/code?phone=YOUR_NUMBER, not by scanning a QR.
    printQRInTerminal:        false,
    browser:                  ['ADVIX-MD', 'Chrome', '20.0.04'],
    auth: {
      creds: authState.creds,
      keys:  makeCacheableSignalKeyStore(authState.keys, silentLogger),
    },
    msgRetryCounterCache:     msgRetryCache,
    generateHighQualityLinkPreview: true,
    defaultQueryTimeoutMs:    60_000,

    // Allow Baileys to look up past messages for retry/quote flows
    getMessage: async (key) => {
      const msg = getMessage(jidNormalizedUser(key.remoteJid), key.id);
      return msg?.message || undefined;
    },
  });

  state.sock = sock;

  // ── Persist credentials whenever Baileys updates them ──────────────
  sock.ev.on('creds.update', saveCreds);

  // ── Sync contacts/chats into our in-memory store ───────────────────
  bindToSock(sock);

  // ── Register application-level event handlers (webhooks, etc.) ─────
  handleEvents(sock);

  // ── Connection lifecycle ───────────────────────────────────────────
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    // WhatsApp is waiting for auth — pairing code was requested or QR generated.
    // Since we use number pairing, this just means the socket is ready.
    if (qr) {
      state.qr     = qr;
      state.status = 'qr';
      console.log(chalk.yellow('📱 Pairing mode — call GET /pair/code?phone=YOUR_NUMBER to link.'));
    }

    if (connection === 'open') {
      state.status         = 'connected';
      state.qr             = null;
      state.reconnectCount = 0;
      state.user           = {
        id:    sock.user.id,
        name:  sock.user.name || '',
        phone: sock.user.id.split(':')[0],
      };
      console.log(chalk.green(`✅ WhatsApp connected — ${state.user.name} (${state.user.phone})`));
    }

    if (connection === 'close') {
      state.status = 'disconnected';
      state.sock   = null;

      const code       = lastDisconnect?.error?.output?.statusCode;
      const loggedOut  =
        code === DisconnectReason.loggedOut ||
        code === 401;

      if (loggedOut) {
        console.log(chalk.red('❌ Logged out by WhatsApp. Update SESSION_ID and restart.'));
        // Do NOT reconnect — credentials are invalid
        return;
      }

      if (state.reconnectCount >= MAX_RECONNECT) {
        console.log(chalk.red(`❌ Gave up after ${MAX_RECONNECT} reconnect attempts.`));
        return;
      }

      state.reconnectCount++;
      // Exponential back-off: 5 s, 10 s, 20 s … capped at 60 s
      const delay = Math.min(5_000 * Math.pow(2, state.reconnectCount - 1), 60_000);
      console.log(
        chalk.yellow(`🔄 Reconnecting in ${delay / 1000}s (attempt ${state.reconnectCount}/${MAX_RECONNECT})…`),
      );
      setTimeout(() => {
        connectToWhatsApp().catch(err =>
          console.error(chalk.red('Reconnect error:'), err.message),
        );
      }, delay);
    }
  });

  return sock;
}

module.exports = { getSock, getConnectionStatus, connectToWhatsApp };
