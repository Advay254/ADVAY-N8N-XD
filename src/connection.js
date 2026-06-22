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

const SESSION_DIR   = path.join(__dirname, '../session');
const msgRetryCache = new NodeCache();
const MAX_RECONNECT = 10;

// ─── Shared mutable state (module singleton) ─────────────────────────
const state = {
  sock:             null,
  status:           'disconnected',
  user:             null,
  qr:               null,
  reconnectCount:   0,

  // ── Pairing state ──────────────────────────────────────────────────
  // Persists across socket reconnects so we can auto-renew the code.
  pairingPhone:     null,   // set once by /pair/code; survives reconnects
  lastPairingCode:  null,   // most recently issued code (formatted XXXX-XXXX)
  pairingCodeAt:    null,   // Date.now() when code was issued
  codeRequestedForSocket: false, // reset each time a NEW socket is created
};

// ─── Public accessors ────────────────────────────────────────────────
function getSock()             { return state.sock; }
function getConnectionStatus() { return { status: state.status, user: state.user, qr: state.qr }; }

/** Called by /pair/code to register the phone number for this pairing session. */
function setPairingPhone(phone) {
  state.pairingPhone            = phone;
  state.lastPairingCode         = null;
  state.pairingCodeAt           = null;
  state.codeRequestedForSocket  = false; // force fresh request on current socket
}

/** Returns the most recently issued pairing code and its age. */
function getPairingState() {
  return {
    phone:     state.pairingPhone,
    code:      state.lastPairingCode,
    issuedAt:  state.pairingCodeAt,
    ageSeconds: state.pairingCodeAt
      ? Math.floor((Date.now() - state.pairingCodeAt) / 1000)
      : null,
  };
}

// ─── Internal: request a pairing code for the stored phone ───────────
async function requestPairingCodeInternal(sock) {
  if (!state.pairingPhone)                   return;
  if (sock.authState?.creds?.registered)     return;
  if (state.codeRequestedForSocket)          return; // already done for this socket

  state.codeRequestedForSocket = true;

  try {
    const raw   = await sock.requestPairingCode(state.pairingPhone);
    const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const code  = clean.match(/.{1,4}/g)?.join('-') || raw;

    state.lastPairingCode = code;
    state.pairingCodeAt   = Date.now();

    console.log(chalk.cyan(`🔢 Pairing code for ${state.pairingPhone}: ${chalk.bold(code)}`));
    console.log(chalk.cyan('   Enter it in WhatsApp within ~160 seconds.'));
  } catch (err) {
    state.codeRequestedForSocket = false; // allow retry
    console.warn(chalk.yellow('⚠️  Auto pairing code request failed:'), err.message);
  }
}

// ─── Main connection function ─────────────────────────────────────────
async function connectToWhatsApp() {
  state.status = 'connecting';
  console.log(chalk.blue('🔄 Connecting to WhatsApp…'));

  const { version }                     = await fetchLatestBaileysVersion();
  const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);

  const silentLogger = pino({ level: 'silent' });

  // Reset per-socket pairing flag so a fresh code is issued on this connection
  state.codeRequestedForSocket = false;

  const sock = makeWASocket({
    version,
    logger:                          silentLogger,
    printQRInTerminal:               false, // always off — we use number pairing
    browser:                         ['ADVIX-MD', 'Chrome', '20.0.04'],
    auth: {
      creds: authState.creds,
      keys:  makeCacheableSignalKeyStore(authState.keys, silentLogger),
    },
    msgRetryCounterCache:            msgRetryCache,
    generateHighQualityLinkPreview:  true,
    defaultQueryTimeoutMs:           60_000,
    getMessage: async (key) => {
      const msg = getMessage(jidNormalizedUser(key.remoteJid), key.id);
      return msg?.message || undefined;
    },
  });

  state.sock = sock;

  sock.ev.on('creds.update', saveCreds);
  bindToSock(sock);
  handleEvents(sock);

  // ── Connection lifecycle ───────────────────────────────────────────
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      state.qr     = qr;
      state.status = 'qr';

      if (state.pairingPhone) {
        // Auto-request pairing code for the stored phone.
        // Only fires once per socket session (codeRequestedForSocket guard).
        await requestPairingCodeInternal(sock);
      } else {
        console.log(chalk.yellow('📱 Pairing mode — call GET /pair/code?phone=YOUR_NUMBER to link.'));
      }
    }

    if (connection === 'open') {
      state.status         = 'connected';
      state.qr             = null;
      state.reconnectCount = 0;
      state.lastPairingCode = null; // clear — no longer needed
      state.pairingCodeAt   = null;
      state.user = {
        id:    sock.user.id,
        name:  sock.user.name || '',
        phone: sock.user.id.split(':')[0],
      };
      console.log(chalk.green(`✅ WhatsApp connected — ${state.user.name} (${state.user.phone})`));
      console.log(chalk.green('   Call GET /pair/session to export your SESSION_ID.'));
    }

    if (connection === 'close') {
      state.status = 'disconnected';
      state.sock   = null;

      const code      = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut || code === 401;

      if (loggedOut) {
        console.log(chalk.red('❌ Logged out by WhatsApp. Update SESSION_ID and restart.'));
        return;
      }

      if (state.reconnectCount >= MAX_RECONNECT) {
        console.log(chalk.red(`❌ Gave up after ${MAX_RECONNECT} reconnect attempts.`));
        return;
      }

      state.reconnectCount++;
      // Exponential back-off: 5 s, 10 s, 20 s … capped at 60 s
      const delay = Math.min(5_000 * Math.pow(2, state.reconnectCount - 1), 60_000);
      console.log(chalk.yellow(
        `🔄 Reconnecting in ${delay / 1000}s (attempt ${state.reconnectCount}/${MAX_RECONNECT})…`,
      ));

      if (state.pairingPhone) {
        console.log(chalk.cyan(
          `   Phone ${state.pairingPhone} stored — a fresh pairing code will be issued automatically.`,
        ));
      }

      setTimeout(() => {
        connectToWhatsApp().catch(err =>
          console.error(chalk.red('Reconnect error:'), err.message),
        );
      }, delay);
    }
  });

  return sock;
}

module.exports = {
  getSock,
  getConnectionStatus,
  connectToWhatsApp,
  setPairingPhone,
  getPairingState,
};
