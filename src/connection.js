'use strict';

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  Browsers,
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

// Pairing-code only — no QR support. state.status is one of:
// 'disconnected' | 'connecting' | 'connected'
const state = {
  sock:           null,
  status:         'disconnected',
  user:           null,
  reconnectCount: 0,
};

function getSock()             { return state.sock; }
function getConnectionStatus() { return { status: state.status, user: state.user }; }

/**
 * hasCredentials() checks creds.registered, not just file existence.
 *
 * Baileys creates creds.json immediately on first useMultiFileAuthState() call
 * with registered: false. A plain fs.existsSync() check would always return
 * true after the first connect attempt, making the no-reconnect guard below
 * useless.
 */
function hasCredentials() {
  try {
    if (!fs.existsSync(CREDS_PATH)) return false;
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
    return creds.registered === true || (creds.me != null && creds.me.id != null);
  } catch {
    return false;
  }
}

async function connectToWhatsApp() {
  // ── Reentrancy guard ──────────────────────────────────────────────
  // If a socket is already active or starting up, reuse it instead of
  // creating a second one. Without this, two near-simultaneous callers
  // (e.g. the auto-reconnect timer firing at the same moment the /pair
  // UI requests a fresh code) can each start their own Baileys socket
  // against the SAME session/ files. Both then race to read/write
  // creds.json and negotiate with WhatsApp under the same identity,
  // which corrupts the in-progress handshake — this is what was
  // producing "Couldn't link device" even though the code looked valid.
  // This check is synchronous (no `await` before it), so it closes the
  // race completely: whichever call reaches this line first wins, and
  // any other call reaching it afterwards sees the status already
  // flipped and backs off.
  if (state.status === 'connecting') {
    console.log(chalk.yellow('⏳ A connection attempt is already active — reusing it.'));
    return state.sock;
  }

  state.status = 'connecting';
  console.log(chalk.blue('🔄 Connecting to WhatsApp…'));

  const { version }                     = await fetchLatestBaileysVersion();
  const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const silentLogger                    = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    logger:                         silentLogger,
    printQRInTerminal:              false,
    // Baileys' own docs: pairing (by code) requires a valid/logical
    // browser identity here, or the final "link device" confirmation is
    // rejected by WhatsApp's servers even though the code looked fine.
    // A made-up name+version (e.g. a fake Chrome build number) causes
    // exactly the "Couldn't link device" failure we were hitting.
    browser:                        Browsers.macOS('Google Chrome'),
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
    const { connection, lastDisconnect } = update;
    // No QR handling — this bot pairs by phone number/code only. If
    // Baileys ever surfaces `update.qr` (it shouldn't, since a pairing
    // code is always requested before that would happen — see
    // ensureConnecting() below) it's simply ignored.

    if (connection === 'open') {
      state.status         = 'connected';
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

/**
 * ensureConnecting()
 *
 * Called by /pair/code before requesting a pairing code. Guarantees exactly
 * one connection attempt is running and hands back the socket the moment it
 * exists.
 *
 * Deliberately does NOT wait for any "ready" event before returning —
 * sock.requestPairingCode() has to be called before WhatsApp's servers
 * commit that socket to a QR-based flow. Waiting first (e.g. for a QR, back
 * when this bot still supported QR pairing) meant the code was requested
 * too late: it would generate and display fine, but the phone-side
 * confirmation would never land. connectToWhatsApp() returns synchronously
 * right after the socket is constructed — before any server frames have
 * been processed — so the socket handed back here is always "fresh".
 *
 * - Already connected      → returns immediately.
 * - Already connecting     → waits briefly for that existing attempt's
 *                             socket instance rather than starting a
 *                             duplicate.
 * - Genuinely disconnected → wipes stale session files (safe, since
 *                             nothing is using them) and starts fresh.
 *
 * This is the single entry point pair.js uses so two route handlers (or two
 * browser tabs) can never independently decide to wipe the session
 * directory and start competing sockets.
 */
async function ensureConnecting() {
  if (state.status === 'connected') return state.sock;

  if (state.status === 'disconnected') {
    await fs.emptyDir(SESSION_DIR);
    await connectToWhatsApp();
    return state.sock;
  }

  // A connection attempt is already in flight — grab its socket as soon
  // as it exists rather than waiting on any connection.update event.
  for (let i = 0; i < 20; i++) {
    if (state.status === 'connected' || state.sock) return state.sock;
    await new Promise(r => setTimeout(r, 200));
  }
  return state.sock;
}

module.exports = { getSock, getConnectionStatus, connectToWhatsApp, ensureConnecting };
