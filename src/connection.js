'use strict';

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  Browsers,
} = require('@whiskeysockets/baileys');

const pino      = require('pino');
const path      = require('path');
const fs        = require('fs-extra');
const chalk     = require('chalk');

const { handleEvents }           = require('./handler');
const { bindToSock, getMessage } = require('./store');
const setting                    = require('../setting');
const { pool, isDbEnabled }      = require('./db/pool');        // [PATCH]
const { usePostgresAuthState }   = require('./db/authState');   // [PATCH]

const SESSION_DIR   = path.join(__dirname, '../session');
const CREDS_PATH    = path.join(SESSION_DIR, 'creds.json');
const MAX_RECONNECT = 10;

// Pairing-code only — no QR support. state.status is one of:
// 'disconnected' | 'connecting' | 'connected'
const state = {
  sock:            null,
  status:          'disconnected',
  user:            null,
  reconnectCount:  0,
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
 * authState.creds.registered is only ever set to true deep inside Baileys'
 * own handling of a genuine, server-confirmed pairing response — that's
 * the one real signal.
 */
async function hasCredentials() {
  // [PATCH] DB-backed check — mirrors the exact same registered:true signal,
  // just read from wa_auth_state instead of creds.json.
  if (isDbEnabled()) {
    try {
      const res = await pool.query('SELECT value FROM wa_auth_state WHERE key = $1', ['creds']);
      if (!res.rows.length) return false;
      return res.rows[0].value?.registered === true;
    } catch {
      return false;
    }
  }
  try {
    if (!fs.existsSync(CREDS_PATH)) return false;
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
    return creds.registered === true;
  } catch {
    return false;
  }
}

/**
 * Version fetch — deliberately NOT using Baileys' own fetchLatestBaileysVersion().
 *
 * That helper (as of the current Baileys source) fetches Defaults/index.ts
 * — the raw TypeScript file — and regex-matches a specific line number to
 * pull the version array out of source code. That's fragile: it breaks
 * silently (falls back with no visible warning) if upstream ever
 * reformats that file. FEE-XMD and Toxic-MD both sidestep this entirely by
 * fetching Defaults/baileys-version.json directly — a small, stable, actual
 * JSON file meant for exactly this — with an explicit, logged fallback if
 * the fetch fails for any reason. Copying that approach exactly.
 */
async function fetchVersion() {
  try {
    const res = await fetch('https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json');
    const json = await res.json();
    if (!Array.isArray(json.version) || json.version.length < 3) throw new Error('malformed version.json');
    return json.version;
  } catch (err) {
    const fallback = [2, 3000, 1015901307];
    console.log(chalk.yellow(`⚠️  Failed to fetch latest Baileys version (${err.message}), using fallback: ${fallback.join('.')}`));
    return fallback;
  }
}

async function connectToWhatsApp() {
  // ── Reentrancy guard ──────────────────────────────────────────────
  // If a socket is already active or starting up, reuse it instead of
  // creating a second one — avoids two callers racing to read/write
  // creds.json and negotiate with WhatsApp under the same identity.
  if (state.status === 'connecting') {
    console.log(chalk.yellow('⏳ A connection attempt is already active — reusing it.'));
    return state.sock;
  }

  state.status = 'connecting';
  console.log(chalk.blue('🔄 Connecting to WhatsApp…'));

  const version                         = await fetchVersion();
  const { state: authState, saveCreds } = isDbEnabled()               // [PATCH]
    ? await usePostgresAuthState(pool)
    : await useMultiFileAuthState(SESSION_DIR);
  // TEMPORARY: debug-level logging so we can see WhatsApp's actual raw
  // protocol responses during the handshake/pairing exchange, instead of
  // inferring what happened from a generic phone-side error message.
  // Switch DEBUG_BAILEYS=false (or remove the env var) once this is
  // diagnosed — debug logs are verbose and will fill up Render's log
  // volume fast.
  const debugMode    = process.env.DEBUG_BAILEYS === 'true';
  const silentLogger = pino({ level: debugMode ? 'debug' : 'silent' });

  // Full config below matches a known-working reference implementation
  // field for field (not just the fields that seemed relevant) — after a
  // few rounds of fixing individual fields and still hitting "Couldn't
  // link device", the reliable move is parity with something proven to
  // work end-to-end rather than more isolated guesses.
  const sock = makeWASocket({
    version,
    logger:                         silentLogger,
    printQRInTerminal:              false,
    browser:                        Browsers.macOS('Chrome'), // exact string match required, see note below
    syncFullHistory:                false,
    markOnlineOnConnect:            false,
    connectTimeoutMs:               60_000,
    defaultQueryTimeoutMs:          60_000,
    // Baileys starts an internal ref-refresh cycle (first ref lives 60s,
    // every one after only 20s) the moment the socket registers —
    // regardless of whether pairing is by QR or by code. Once the refs
    // run out it kills the connection with "QR refs attempts ended",
    // even mid-pairing. Default total runway is under 2 minutes from
    // connect, which isn't enough time for a real person to load the
    // page, type their number, unlock their phone, and enter the code.
    // This extends every ref's lifetime so the connection survives that.
    qrTimeout:                      10 * 60_000,
    keepAliveIntervalMs:            25_000,
    generateHighQualityLinkPreview: true,
    emitOwnEvents:                  true,
    fireInitQueries:                true,
    retryRequestDelayMs:            250,
    maxMsgRetryCount:                5,
    userDevicesCache:               new Map(),
    transactionOpts:                { maxCommitRetries: 3, delayBetweenTriesMs: 500 },
    auth: {
      creds: authState.creds,
      keys:  makeCacheableSignalKeyStore(authState.keys, silentLogger),
    },
    // Rewrites legacy buttons/template/list messages into a view-once
    // wrapper so newer WhatsApp clients still render them. Unrelated to
    // pairing, but ported for parity since this bot relays arbitrary
    // message types on behalf of n8n.
    patchMessageBeforeSending: (message) => {
      try {
        if (!message || typeof message !== 'object') return message;
        const hasLegacyInteractive = !!message.buttonsMessage || !!message.templateMessage || !!message.listMessage;
        if (!hasLegacyInteractive) return message;
        if (message.viewOnceMessage || message.ephemeralMessage) return message;
        return { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} }, ...message } } };
      } catch {
        return message;
      }
    },
    getMessage: async (key) => {
      const msg = getMessage(jidNormalizedUser(key.remoteJid), key.id);
      return msg?.message || undefined;
    },
  });

  state.sock            = sock;
  state.socketCreatedAt = Date.now();

  sock.ev.on('creds.update', saveCreds);
  bindToSock(sock);
  handleEvents(sock);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;
    // No QR handling — this bot pairs by phone number/code only.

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
        if (!(await hasCredentials())) {
          console.log(chalk.yellow('⚠️  WhatsApp rejected connection (not yet paired).'));
          console.log(chalk.cyan(`   Open ${setting.BASE_URL}/pair to start a fresh session.`));
        } else {
          console.log(chalk.red('❌ Logged out by WhatsApp. Update SESSION_ID and restart.'));
        }
        return;
      }

      // Never auto-reconnect before pairing is complete.
      // Repeated unauthenticated connections trigger WA 401 bans.
      if (!(await hasCredentials())) {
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
 * Called by /pair/code before requesting a pairing code. Waits out
 * whatever's left of a fixed handshake-settle window (default 3000ms,
 * matching the flat delay used before requestPairingCode() in both
 * reference implementations) before handing the socket back — calling
 * requestPairingCode() before WhatsApp's Noise handshake actually finishes
 * sends a request that looks successful client-side but WhatsApp silently
 * can't decrypt, which is the "code generates, phone never notified"
 * failure mode. An already-alive socket (e.g. from server startup) that's
 * past this window isn't delayed further.
 */
const HANDSHAKE_SETTLE_MS = parseInt(process.env.HANDSHAKE_SETTLE_MS || '3000', 10);

async function ensureConnecting() {
  if (state.status === 'connected') return state.sock;

  if (state.status === 'disconnected') {
    if (isDbEnabled()) {                          // [PATCH]
      await pool.query('DELETE FROM wa_auth_state');
    } else {
      await fs.emptyDir(SESSION_DIR);
    }
    await connectToWhatsApp();
  } else {
    for (let i = 0; i < 20; i++) {
      if (state.status === 'connected' || state.sock) break;
      await new Promise(r => setTimeout(r, 200));
    }
  }

  if (state.status === 'connected') return state.sock;
  if (!state.sock) return state.sock;

  const elapsed      = Date.now() - state.socketCreatedAt;
  const stillNeeded  = HANDSHAKE_SETTLE_MS - elapsed;
  if (stillNeeded > 0) {
    console.log(chalk.blue(`⏳ Waiting ${stillNeeded}ms for WhatsApp handshake to settle before requesting a code…`));
    await new Promise(r => setTimeout(r, stillNeeded));
  }

  return state.sock;
}

module.exports = { getSock, getConnectionStatus, connectToWhatsApp, ensureConnecting };
