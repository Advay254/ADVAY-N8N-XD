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
const fs        = require('fs-extra');
const chalk     = require('chalk');

const { handleEvents }           = require('./handler');
const { bindToSock, getMessage } = require('./store');
const setting                    = require('../setting');

const SESSION_DIR   = path.join(__dirname, '../session');
const CREDS_PATH    = path.join(SESSION_DIR, 'creds.json');
const msgRetryCache = new NodeCache();
const MAX_RECONNECT = 10;

const state = {
  sock:           null,
  status:         'disconnected',
  user:           null,
  qr:             null,
  reconnectCount: 0,
};

function getSock()             { return state.sock; }
function getConnectionStatus() { return { status: state.status, user: state.user, qr: state.qr }; }

/**
 * FIXED hasCredentials() — checks creds.registered, not just file existence.
 *
 * Baileys creates creds.json immediately on first useMultiFileAuthState() call
 * with registered: false. The old check (fs.existsSync) always returned true
 * after the first connect, making the no-reconnect guard useless.
 */
function hasCredentials() {
  try {
    if (!fs.existsSync(CREDS_PATH)) return false;
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
    // registered becomes true only after a successful pairing
    return creds.registered === true || (creds.me != null && creds.me.id != null);
  } catch {
    return false;
  }
}

async function connectToWhatsApp() {
  state.status = 'connecting';
  console.log(chalk.blue('🔄 Connecting to WhatsApp…'));

  const { version }                     = await fetchLatestBaileysVersion();
  const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const silentLogger                    = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    logger:                         silentLogger,
    printQRInTerminal:              false,
    browser:                        ['ADVIX-MD', 'Chrome', '20.0.04'],
    auth: {
      creds: authState.creds,
      keys:  makeCacheableSignalKeyStore(authState.keys, silentLogger),
    },
    msgRetryCounterCache:           msgRetryCache,
    generateHighQualityLinkPreview: true,
    defaultQueryTimeoutMs:          60_000,
    getMessage: async (key) => {
      const msg = getMessage(jidNormalizedUser(key.remoteJid), key.id);
      return msg?.message || undefined;
    },
  });

  state.sock = sock;

  sock.ev.on('creds.update', saveCreds);
  bindToSock(sock);
  handleEvents(sock);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      state.qr     = qr;
      state.status = 'qr';
      if (!hasCredentials()) {
        console.log(chalk.cyan(`📱 Ready for pairing — open ${setting.BASE_URL}/pair`));
      }
    }

    if (connection === 'open') {
      state.status         = 'connected';
      state.qr             = null;
      state.reconnectCount = 0;
      state.user = {
        id:    sock.user.id,
        name:  sock.user.name || '',
        phone: sock.user.id.split(':')[0],
      };
      console.log(chalk.green(`✅ WhatsApp connected — ${state.user.name} (${state.user.phone})`));
    }

    if (connection === 'close') {
      state.status = 'disconnected';
      state.sock   = null;

      const code      = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut || code === 401;

      if (loggedOut) {
        if (!hasCredentials()) {
          console.log(chalk.yellow('⚠️  WhatsApp rejected connection (not yet paired).'));
          console.log(chalk.cyan(`   Open ${setting.BASE_URL}/pair to start a fresh session.`));
        } else {
          console.log(chalk.red('❌ Logged out by WhatsApp. Update SESSION_ID and restart.'));
        }
        return;
      }

      // Never auto-reconnect before pairing is complete.
      // Repeated unauthenticated connections trigger WA 401 bans.
      if (!hasCredentials()) {
        console.log(chalk.yellow('⚠️  Connection dropped before pairing was completed.'));
        console.log(chalk.cyan(`   Open ${setting.BASE_URL}/pair and click "Generate code" to try again.`));
        return;
      }

      if (state.reconnectCount >= MAX_RECONNECT) {
        console.log(chalk.red(`❌ Gave up after ${MAX_RECONNECT} reconnect attempts.`));
        return;
      }

      state.reconnectCount++;
      const delay = Math.min(5_000 * Math.pow(2, state.reconnectCount - 1), 60_000);
      console.log(chalk.yellow(
        `🔄 Reconnecting in ${delay / 1000}s (attempt ${state.reconnectCount}/${MAX_RECONNECT})…`,
      ));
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
