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
  socketCreatedAt: 0,
};

function getSock()             { return state.sock; }
function getConnectionStatus() { return { status: state.status, user: state.user }; }

/**
 * hasCredentials() checks creds.registered — NOT creds.me, and not just file
 * existence.
 *
 * Baileys creates creds.json immediately on first useMultiFileAuthState()
 * call with registered: false, so a plain fs.existsSync() check would
 * always return true after the first connect attempt.
 *
 * creds.me is NOT a safe signal either, even though it looks like one.
 * sock.requestPairingCode() sets authState.creds.me and saves it to disk
 * the moment a code is requested — before WhatsApp has confirmed anything.
 * If someone requests a code and never actually completes pairing on their
 * phone, creds.me is still sitting there on disk. Treating that as "has
 * credentials" makes the next reconnect attempt a LOGIN (using an identity
 * WhatsApp never actually approved) instead of a fresh registration —
 * WhatsApp correctly rejects that as unauthorized, which is why a failed
 * pairing attempt was showing up as "❌ Logged out by WhatsApp" on a
 * subsequent reconnect. authState.creds.registered is only ever set to
 * true deep inside Baileys' own handling of a genuine, server-confirmed
 * pairing response — that's the one real signal.
 */
function hasCredentials() {
  try {
    if (!fs.existsSync(CREDS_PATH)) return false;
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
    return creds.registered === true;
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
    // WhatsApp does an EXACT string match on this against a small fixed
    // table (Chrome/Edge/Firefox/IE/Opera/Safari) to compute the
    // "companion platform id" sent in the pairing-code registration IQ.
    // Anything that doesn't match exactly — including something as close
    // as "Google Chrome" — falls through to an "unrecognized platform"
    // value, which WhatsApp accepts the code for but then silently
    // rejects at the final device-link confirmation. That produces
    // exactly "Couldn't link device" on the phone with zero server-side
    // error on our end. Must be exactly 'Chrome'.
    browser:                        Browsers.macOS('Chrome'),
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
  state.socketCreatedAt = Date.now();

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
 * one connection attempt is running and hands back a socket that's actually
 * ready to send a pairing-code request.
 *
 * "Ready" here specifically means: past WhatsApp's Noise Protocol handshake,
 * not just "the socket object exists" or "the raw WebSocket is open". Those
 * two are NOT the same thing — sock.requestPairingCode() sends its request
 * via sendNode(), which only checks that the raw WebSocket is open. It does
 * not check whether the handshake (hello → server response → clientFinish →
 * noise.finishInit(), all internal to Baileys, triggered off the WebSocket's
 * 'open' event) has actually finished. Call it too early and the request
 * gets encoded with an incomplete handshake state: it sends with no
 * client-side error (the socket genuinely is open), but WhatsApp's servers
 * can't decrypt it and silently drop it — no error back, no push
 * notification on the phone, nothing. The code displays fine and just never
 * works. Baileys doesn't expose a public "handshake finished" event, so
 * HANDSHAKE_SETTLE_MS is a deliberate fixed buffer, not a magic number —
 * it's the same workaround used by working pairing-code implementations
 * elsewhere for exactly this reason.
 *
 * - Already connected        → returns immediately.
 * - Genuinely disconnected   → wipes stale session files, starts a fresh
 *                               socket, waits out the full settle time.
 * - Already connecting       → an older socket (e.g. from server startup)
 *                               may already be well past its settle window,
 *                               so this only waits out whatever time is
 *                               actually left — no needless delay on a
 *                               socket that's already handshaken.
 */
const HANDSHAKE_SETTLE_MS = parseInt(process.env.HANDSHAKE_SETTLE_MS || '3000', 10);

async function ensureConnecting() {
  if (state.status === 'connected') return state.sock;

  if (state.status === 'disconnected') {
    await fs.emptyDir(SESSION_DIR);
    await connectToWhatsApp();
  } else {
    // A connection attempt is already in flight — grab its socket as soon
    // as it exists rather than starting a duplicate.
    for (let i = 0; i < 20; i++) {
      if (state.status === 'connected' || state.sock) break;
      await new Promise(r => setTimeout(r, 200));
    }
  }

  if (state.status === 'connected') return state.sock;
  if (!state.sock) return state.sock;

  const elapsed  = Date.now() - state.socketCreatedAt;
  const stillNeeded = HANDSHAKE_SETTLE_MS - elapsed;
  if (stillNeeded > 0) {
    console.log(chalk.blue(`⏳ Waiting ${stillNeeded}ms for WhatsApp handshake to settle before requesting a code…`));
    await new Promise(r => setTimeout(r, stillNeeded));
  }

  return state.sock;
}

module.exports = { getSock, getConnectionStatus, connectToWhatsApp, ensureConnecting };
