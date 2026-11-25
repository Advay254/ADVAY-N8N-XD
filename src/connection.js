'use strict';

// Runtime manager for WhatsApp sockets, one per connection.
//
// Ownership rules (these are the point of this file):
//   - A socket is only ever created while THIS instance holds the
//     connection's lease in gw_leases. During a deploy the old and new
//     instance overlap, and two sockets on one account kick each other off.
//   - A single supervisor loop (every few seconds) renews the leases we hold,
//     acquires leases for linked connections, and (re)connects them. If a
//     lease can no longer be proven (taken over, or not renewed in time) the
//     socket is closed immediately, without logging out.
//   - Credentials are wiped in exactly one place: beginPairing(), and only for
//     a connection that is not linked. Logout, disconnects, reconnects and
//     redeploys never delete credentials.
//   - State is only created for connections that exist in the database. A
//     name or id that does not exist never gets an empty in-memory state.
//
// Pairing is by phone-number code only (no QR).

const os      = require('os');
const crypto  = require('crypto');
const pino    = require('pino');
const {
  default: makeWASocket,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  Browsers,
} = require('@whiskeysockets/baileys');

const setting       = require('../setting');
const log           = require('./log');
const db            = require('./db/pool');
const connectionsDb = require('./db/connections');
const leases        = require('./db/leases');
const { useEncryptedPostgresAuthState, wipeForPairing, listSessionKeys, deleteSessionKeys } = require('./db/authState');
const { handleEvents, forgetSeen } = require('./handler');
const store         = require('./store');
const webhook       = require('./webhook');
const rateLimiter   = require('./rateLimiter');
const safety        = require('./safety');
const autostatus    = require('./autostatus');
const batching      = require('./batching');
const history       = require('./history');
const selfcmd       = require('./selfcmd');
const resend        = require('./resend');
const NodeCache     = require('node-cache');
const takeover      = require('./takeover');
const { RECONNECT } = require('./safety/constants');
const jids         = require('./jids');

const DEVICE_CACHE_TTL_S = 5 * 60;   // how long a contact's device list is reused (Baileys' own default)

const OWNER_ID          = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
const TICK_MS           = 5_000;
const LEASE_TTL_MS      = leases.LEASE_TTL_SEC * 1000;
const LEASE_SAFETY_MS   = 5_000;
const VERSION_TTL_MS    = 6 * 3_600_000;   // WhatsApp Web version is cached for hours

const states = new Map(); // connection id -> runtime state
let stopping  = false;
let tickTimer = null;
let ticking   = false;
let tickAgain = false;
let lastBootSlot = 0;   // staggers the first connect of every linked connection after a boot

class PairingError extends Error {
  // The message is written for the caller and is safe to return.
  constructor(statusCode, message) { super(message); this.statusCode = statusCode; this.expose = true; }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// ── State ─────────────────────────────────────────────────────────────
function newState(row) {
  return {
    id: row.id,
    name: row.name,
    linkState: row.linkState,      // 'new' | 'linked' | 'unlinked'
    sock: null,
    authStore: null,
    status: 'disconnected',        // 'disconnected' | 'connecting' | 'connected'
    user: null,
    held: false,
    leaseValidUntil: 0,
    pairing: false,
    beginning: false,
    connecting: false,
    nextAttemptAt: 0,
    reconnectCount: 0,
    socketCreatedAt: 0,
    linkDirty: false,
    bootScheduled: false,
    lastError: null,
    deleted: false,
  };
}

function ensureState(row) {
  let s = states.get(row.id);
  if (!s) { s = newState(row); states.set(row.id, s); }
  s.name = row.name;
  return s;
}

function wantsRunning(s) {
  return s.linkState === 'linked' || s.pairing;
}

function publicStatus(s) {
  if (s.status !== 'disconnected') return s.status;
  if (wantsRunning(s) && !s.held) return 'standby';
  if (s.linkState === 'unlinked') return 'logged_out';
  return 'disconnected';
}

function getSock(id) { const s = states.get(id); return s ? s.sock : null; }

// The safety engine reaches the socket through these, never by importing this file.
safety.configure({
  getSock,
  isConnected: (id) => { const s = states.get(id); return !!(s && s.status === 'connected' && s.sock); },
});

autostatus.configure({
  getSock,
  isConnected: (id) => { const s = states.get(id); return !!(s && s.status === 'connected' && s.sock); },
});

// Read receipts and presence are never sent automatically. The public
// readMessages and sendPresenceUpdate of the socket are replaced by functions
// that refuse; the real ones live on sock.explicit and are only used by routes
// that a caller invoked on purpose (and by typing before a send).
function lockAutomaticSignals(sock) {
  const explicit = {
    readMessages: sock.readMessages.bind(sock),
    sendPresenceUpdate: sock.sendPresenceUpdate.bind(sock),
  };
  const refuse = async () => { throw new Error('Automatic read receipts and presence updates are disabled; use the explicit API calls.'); };
  sock.readMessages = refuse;
  sock.sendPresenceUpdate = refuse;
  sock.explicit = explicit;
}

function getConnectionStatus(id) {
  const s = states.get(id);
  if (!s) return { status: 'disconnected', user: null };
  return { status: publicStatus(s), user: s.user };
}

function getRuntimeInfo(id) {
  const s = states.get(id);
  if (!s) return { status: 'disconnected', user: null, leaseHeld: false, lastError: null };
  return { status: publicStatus(s), user: s.user, leaseHeld: s.held, lastError: s.lastError };
}

function getAllLiveStatuses() {
  const out = {};
  for (const s of states.values()) out[s.id] = { status: publicStatus(s), user: s.user };
  return out;
}

// ── Leases ────────────────────────────────────────────────────────────
async function acquireLease(s) {
  const startedAt = Date.now();
  const ok = await leases.tryAcquire(s.id, OWNER_ID);
  if (ok) { s.held = true; s.leaseValidUntil = startedAt + LEASE_TTL_MS - LEASE_SAFETY_MS; }
  return ok;
}

async function releaseLease(s) {
  autostatus.detach(s.id);   // the schedule only runs where the lease is held
  takeover.detach(s.id);     // so do the chat pauses
  s.held = false;
  s.leaseValidUntil = 0;
  try { await leases.release(s.id, OWNER_ID); }
  catch (err) { log.debug('Could not release a lease; it will expire on its own.', { message: err && err.message }); }
}

function loseLease(s, why) {
  log.warn(`Stopping the socket for connection "${s.name}": ${why}.`);
  autostatus.detach(s.id);
  takeover.detach(s.id);
  s.held = false;
  s.leaseValidUntil = 0;
  s.pairing = false;
  stopSocket(s);
}

function enforceLeaseDeadlines() {
  const now = Date.now();
  for (const s of states.values()) {
    if (s.held && now > s.leaseValidUntil) loseLease(s, 'its lease could not be renewed in time');
  }
}

// Closes the socket WITHOUT logging out of WhatsApp.
function stopSocket(s) {
  const sock = s.sock;
  s.sock = null;
  s.status = 'disconnected';
  s.user = null;
  if (sock) {
    try { sock.end(undefined); } catch (err) { log.debug('Socket close error', { message: err && err.message }); }
  }
}

// ── WhatsApp version ──────────────────────────────────────────────────
// Not using Baileys' own fetchLatestBaileysVersion(): it regex-matches a line
// of TypeScript source and breaks silently if upstream reformats the file.
// This reads the small JSON file meant for the purpose and falls back loudly.
const VERSION_URL      = 'https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json';
const FALLBACK_VERSION = [2, 3000, 1015901307];
let versionCache = { value: null, at: 0 };

async function fetchVersion() {
  if (versionCache.value && Date.now() - versionCache.at < VERSION_TTL_MS) return versionCache.value;
  try {
    const res = await fetch(VERSION_URL, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json.version) || json.version.length < 3) throw new Error('malformed version.json');
    versionCache = { value: json.version, at: Date.now() };
    return json.version;
  } catch (err) {
    // Keep using the last good value (and retry in 10 minutes), else the built-in fallback.
    const stale = versionCache.value;
    if (stale) versionCache = { value: stale, at: Date.now() - VERSION_TTL_MS + 10 * 60_000 };
    log.warn(`Could not fetch the latest WhatsApp Web version (${err.message}); using ${(stale || FALLBACK_VERSION).join('.')}.`);
    return stale || FALLBACK_VERSION;
  }
}

// ── Socket lifecycle ──────────────────────────────────────────────────
// Exponential backoff with random jitter. Never a tight loop: at least the base delay.
function backoffMs(count) {
  const raw = Math.min(RECONNECT.baseMs * Math.pow(2, Math.max(0, count - 1)), RECONNECT.maxMs);
  const j = 1 + (Math.random() * 2 - 1) * RECONNECT.jitter;
  return Math.max(RECONNECT.baseMs, Math.round(raw * j));
}

// First connect of each linked connection after a boot: the first goes at
// once, the others follow with random 20 to 60 second gaps, so a redeploy
// does not look like a mass reconnect from one address.
function nextBootSlot() {
  const now = Date.now();
  const [lo, hi] = RECONNECT.bootGapMs;
  const slot = lastBootSlot ? Math.max(now, lastBootSlot + lo + Math.random() * (hi - lo)) : now;
  lastBootSlot = slot;
  return Math.round(slot);
}

function wake() {
  if (stopping) return;
  setImmediate(() => { tick().catch(() => {}); });
}

async function connectSocket(id) {
  const s = states.get(id);
  if (!s || s.deleted || stopping) return null;
  if (s.connecting || s.status === 'connecting' || s.status === 'connected') return s.sock;
  if (!s.held) throw new Error('This instance does not hold the lease for the connection.');

  s.connecting = true;
  s.status = 'connecting';
  s.lastError = null;
  log.info(`Connecting WhatsApp for "${s.name}".`);

  try {
    // Make sure the previous socket's last credential writes are stored
    // before the next socket reads them back.
    if (s.authStore) await s.authStore.flush().catch(() => {});

    const version   = await fetchVersion();
    const authStore = await useEncryptedPostgresAuthState(id);
    await safety.attach(id);   // loads saved counters while this instance holds the lease
    await autostatus.attach(id).catch(err => log.warn('Could not start the auto status schedule.', { message: err && err.message }));
    await takeover.attach(id).catch(err => log.warn('Could not load the chat pauses.', { message: err && err.message }));   // before the socket exists, so no message is judged without them

    if (s.deleted || stopping || !s.held) { s.status = 'disconnected'; return null; }

    const silentLogger = pino({ level: log.isDebug() ? 'debug' : 'silent' });

    const sock = makeWASocket({
      version,
      logger:                         silentLogger,
      printQRInTerminal:              false,
      browser:                        Browsers.macOS('Chrome'),
      syncFullHistory:                false,
      markOnlineOnConnect:            false,
      connectTimeoutMs:               60_000,
      defaultQueryTimeoutMs:          60_000,
      // Baileys runs an internal QR-ref cycle even for pairing-code logins and
      // closes the connection when the refs run out. This keeps the socket
      // alive long enough for a person to type the code on their phone.
      qrTimeout:                      10 * 60_000,
      keepAliveIntervalMs:            25_000,
      generateHighQualityLinkPreview: true,
      emitOwnEvents:                  true,
      fireInitQueries:                true,
      retryRequestDelayMs:            250,
      maxMsgRetryCount:               5,
      // A real cache object (get, set, del, flushAll) with a short lifetime, as Baileys expects. A plain
      // Map has no expiry, so a device list that changed on WhatsApp's side would stay stale.
      userDevicesCache:               (s.devicesCache = new NodeCache({ stdTTL: DEVICE_CACHE_TTL_S, useClones: false, checkperiod: 120 })),
      transactionOpts:                { maxCommitRetries: 3, delayBetweenTriesMs: 500 },
      auth: {
        creds: authStore.state.creds,
        keys:  makeCacheableSignalKeyStore(authStore.state.keys, silentLogger),
      },
      // Rewrites legacy buttons/template/list messages into a view-once
      // wrapper so newer WhatsApp clients still render them.
      patchMessageBeforeSending: (message) => {
        try {
          if (!message || typeof message !== 'object') return message;
          const legacy = !!message.buttonsMessage || !!message.templateMessage || !!message.listMessage;
          if (!legacy) return message;
          if (message.viewOnceMessage || message.ephemeralMessage) return message;
          return { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} }, ...message } } };
        } catch { return message; }
      },
      // Baileys answers a recipient's retry request only with the original content. That is a message
      // received earlier or one this gateway sent (src/resend.js), under either address form of the chat.
      getMessage: async (key) => resend.lookup(id, key),
    });

    lockAutomaticSignals(sock);
    resend.attach(id, sock);   // counts retry requests received from recipients
    s.authStore       = authStore;
    s.sock            = sock;
    s.socketCreatedAt = Date.now();

    sock.ev.on('creds.update', authStore.saveCreds);
    store.bindToSock(sock, id);
    handleEvents(sock, id);
    sock.ev.on('connection.update', (update) => {
      onConnectionUpdate(s, sock, update).catch(err =>
        log.error('Connection update handler failed', { connection: s.name, message: err && err.message }));
    });

    return sock;
  } catch (err) {
    s.status = 'disconnected';
    s.sock = null;
    s.lastError = (err && err.message) || 'Unknown error';
    s.reconnectCount += 1;
    s.nextAttemptAt = Date.now() + backoffMs(s.reconnectCount);
    log.warn(`Could not start the WhatsApp socket for "${s.name}".`, { code: err && err.code, message: err && err.message });
    throw err;
  } finally {
    s.connecting = false;
  }
}

async function onConnectionUpdate(s, sock, update) {
  if (s.sock !== sock) return; // an old socket we already replaced or stopped
  const { connection, lastDisconnect } = update;

  if (connection === 'open') {
    const jid = (sock.user && sock.user.id) || '';
    // A number linked just now (not a reconnect of an already linked one)
    // starts its warm-up from zero.
    const fresh = s.linkState !== 'linked';
    s.status         = 'connected';
    s.reconnectCount = 0;
    s.nextAttemptAt  = 0;
    s.pairing        = false;
    s.lastError      = null;
    s.linkState      = 'linked';
    s.user = {
      id:    jid,
      name:  (sock.user && sock.user.name) || '',
      phone: jid.split('@')[0].split(':')[0],
    };
    log.info(`WhatsApp connected for "${s.name}".`, { phone: s.user.phone });
    store.addActivity(s.id, 'connected', { phone: s.user.phone });
    try {
      await connectionsDb.markLinked(s.id, s.user.phone, fresh);
      if (fresh) safety.onFreshLink(s.id, Date.now());
      s.linkDirty = false;
    } catch (err) {
      s.linkDirty = true; // retried by the supervisor
      log.warn('Could not record the linked state; will retry.', { message: err && err.message });
    }
    return;
  }

  if (connection !== 'close') return;

  const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
    ? lastDisconnect.error.output.statusCode : undefined;
  const detail = (lastDisconnect && lastDisconnect.error && lastDisconnect.error.message) || '';

  s.sock   = null;
  s.status = 'disconnected';
  s.user   = null;
  s.lastError = detail ? `Disconnected (${code || 'no code'}): ${detail}` : `Disconnected (${code || 'no code'})`;
  connectionsDb.setStatus(s.id, 'disconnected').catch(() => {});
  if (code !== DisconnectReason.restartRequired) safety.noteDisconnect(s.id, code);

  if (code === DisconnectReason.forbidden) {
    // WhatsApp refused this account. Reconnecting would only make it worse.
    s.pairing = false;
    s.nextAttemptAt = Infinity;
    batching.drop(s.id);   // disconnected for good: pending batches are discarded
    log.warn(`WhatsApp refused connection "${s.name}" (forbidden). Reconnecting has been stopped.`);
    return;
  }

  if (code === DisconnectReason.loggedOut) {
    s.pairing = false;
    s.nextAttemptAt = Infinity; // never auto-reconnect a logged-out connection
    batching.drop(s.id);   // disconnected for good: pending batches are discarded
    history.purge(s.id);   // logged out by WhatsApp: the stored chat history goes
    if (s.linkState === 'linked') {
      s.linkState = 'unlinked';
      log.warn(`WhatsApp logged out connection "${s.name}". Link it again from the dashboard.`);
      connectionsDb.markUnlinked(s.id).catch(err =>
        log.warn('Could not record the unlinked state.', { message: err && err.message }));
    } else {
      log.warn(`WhatsApp rejected connection "${s.name}" before pairing completed.`);
    }
    return;
  }

  // Never reconnect before pairing is complete: repeated unauthenticated
  // connections can get a number flagged.
  const registered = !!(s.authStore && s.authStore.state.creds.registered === true);
  if (s.linkState !== 'linked' && !registered) {
    s.pairing = false;
    log.warn(`Connection "${s.name}" dropped before pairing completed. Generate a new code from the dashboard.`);
    return;
  }

  if (code === DisconnectReason.restartRequired) {
    s.nextAttemptAt = Date.now();                 // expected right after a successful pairing
  } else if (code === DisconnectReason.connectionReplaced) {
    // Reconnecting would fight the other session. Only a manual reconnect
    // (POST /session/reconnect) or a restart brings it back.
    s.nextAttemptAt = Infinity;
    log.warn(`Connection "${s.name}" was replaced by another session of the same account. Not reconnecting automatically.`);
    return;
  } else {
    s.reconnectCount += 1;
    const delay = backoffMs(s.reconnectCount);
    s.nextAttemptAt = Date.now() + delay;
    const upMin = s.socketCreatedAt ? Math.round((Date.now() - s.socketCreatedAt) / 60_000) : null;
    // The reason text and how long this socket lived are what tell a WhatsApp side drop from a gateway side one.
    log.warn(`Connection "${s.name}" closed; reconnecting in ${Math.round(delay / 1000)}s.`, { code, reason: detail || null, upMinutes: upMin });
  }
  wake();
}

// ── Pairing ───────────────────────────────────────────────────────────
// Returns a socket that is ready to request a pairing code.
//
// This is the ONLY place credentials are wiped, and only for a connection that
// is not linked (never paired, or explicitly unlinked). A linked connection is
// refused, so asking for a code on a paired connection that is merely
// disconnected can never destroy it.
async function beginPairing(id) {
  if (stopping) throw new PairingError(503, 'The service is shutting down.');

  const row = await connectionsDb.getConnection(id);
  if (!row) throw new PairingError(404, 'Connection not found.');
  const s = ensureState(row);
  if (!s.linkDirty) s.linkState = row.linkState;

  if (s.status === 'connected') return s.sock;
  if (s.linkState === 'linked') {
    throw new PairingError(409,
      'This connection is already linked and will reconnect on its own. To link a different number, unlink it first.');
  }
  if (s.beginning) throw new PairingError(409, 'A pairing request for this connection is already in progress.');

  s.beginning = true;
  try {
    if (!s.held) {
      const ok = await acquireLease(s);
      if (!ok) {
        throw new PairingError(409,
          'Another instance of this service currently owns this connection (a deploy may be in progress). Retry in about a minute.');
      }
    }
    s.pairing = true;

    if (s.status === 'disconnected' && !s.connecting) {
      if (s.authStore) await s.authStore.flush().catch(() => {});
      await wipeForPairing(id);   // clears partial or dead credentials; connection is not linked
      s.authStore = null;
      s.nextAttemptAt = 0;
      s.reconnectCount = 0;
      await connectSocket(id);
    } else {
      for (let i = 0; i < 20; i++) {
        if (s.status === 'connected' || s.sock) break;
        await sleep(200);
      }
    }

    if (s.status === 'connected') return s.sock;
    if (!s.sock) return null;

    // Requesting a code before WhatsApp's handshake has finished looks
    // successful but the phone is never notified. Wait out the remainder of a
    // fixed settle window; an already-settled socket is not delayed.
    const remaining = setting.HANDSHAKE_SETTLE_MS - (Date.now() - s.socketCreatedAt);
    if (remaining > 0) await sleep(remaining);
    return s.sock;
  } finally {
    s.beginning = false;
  }
}

// ── Logout and removal ────────────────────────────────────────────────
// Unlinks the device on WhatsApp's side and marks the connection unlinked.
// Credentials are left untouched here; they are dead after a logout and the
// pairing flow clears them when the connection is linked again.
async function logoutConnection(id) {
  const s = states.get(id);
  if (s && s.sock) {
    try { await withTimeout(s.sock.logout(), 8_000); }
    catch (err) { log.warn(`WhatsApp logout for "${s.name}" did not complete cleanly.`, { message: err && err.message }); }
  }
  if (s) {
    stopSocket(s);
    s.pairing = false;
    s.linkState = 'unlinked';
    s.nextAttemptAt = Infinity;
    s.reconnectCount = 0;
    await releaseLease(s);
  }
  batching.drop(id);   // logged out on purpose: pending batches are discarded
  await history.purge(id);   // and its stored chat history goes
  await connectionsDb.markUnlinked(id);
}

function dropLocal(id) {
  store.purgeConnection(id);
  webhook.drop(id);
  rateLimiter.dropGate(id);
  forgetSeen(id);
  safety.drop(id);
  autostatus.detach(id);
  batching.drop(id);   // pending batches of a removed connection are discarded
  history.drop(id);    // and its waiting history writes (the stored rows go with the connection row)
  selfcmd.drop(id);    // and the command bookkeeping kept in memory
  resend.drop(id);     // and the sent messages kept for retries
  takeover.detach(id);
  states.delete(id);
}

// Called before the connection row is deleted.
async function removeConnection(id) {
  const s = states.get(id);
  if (s) {
    s.deleted = true;
    if (s.sock) {
      try { await withTimeout(s.sock.logout(), 8_000); } catch { /* best effort */ }
    }
    stopSocket(s);
    await releaseLease(s);
  }
  dropLocal(id);
}

// Manual reconnect, for a connection that stopped on purpose (replaced by
// another session). Not allowed after a logout or while WhatsApp forbids it.
function requestReconnect(id) {
  const s = states.get(id);
  if (!s) throw new PairingError(404, 'Connection not found.');
  if (s.linkState !== 'linked') throw new PairingError(409, 'This connection is not linked. Link it from the dashboard.');
  if (safety.isConnectBlocked(id)) throw new PairingError(409, 'WhatsApp refused this connection. Reconnecting is blocked until the protective pause ends.');
  if (s.status === 'connected' || s.status === 'connecting') return;
  s.nextAttemptAt = 0;
  s.reconnectCount = 0;
  wake();
}

// ── Supervisor ────────────────────────────────────────────────────────
async function tickOnce() {
  try {
    if (!db.isReady()) { enforceLeaseDeadlines(); return; }

    const rows = await connectionsDb.listConnections();
    const byId = new Map(rows.map(r => [r.id, r]));

    // 1. Connections deleted elsewhere: tear down local state.
    for (const [id, s] of Array.from(states)) {
      if (!byId.has(id)) {
        s.deleted = true;
        stopSocket(s);
        s.held = false;
        dropLocal(id);
        log.warn(`Connection "${s.name}" no longer exists; its socket was stopped.`);
      }
    }

    // 2. Pick up name and link state changes.
    for (const s of states.values()) {
      const r = byId.get(s.id);
      s.name = r.name;
      if (!s.linkDirty) s.linkState = r.linkState;
    }

    // 3. Renew every lease we hold in one statement.
    const held = Array.from(states.values()).filter(s => s.held);
    if (held.length) {
      const startedAt = Date.now();
      const still = await leases.renewMany(OWNER_ID, held.map(s => s.id));
      for (const s of held) {
        if (still.has(s.id)) s.leaseValidUntil = startedAt + LEASE_TTL_MS - LEASE_SAFETY_MS;
        else loseLease(s, 'its lease was taken over by another instance');
      }
    }

    // 4. Acquire leases for, and (re)connect, every connection that should run.
    for (const r of rows) {
      let s = states.get(r.id);
      if (!s && r.linkState === 'linked') s = ensureState(r);
      if (!s) continue;

      if (!wantsRunning(s)) {
        if (s.sock && !s.pairing) stopSocket(s);
        if (s.held && !s.sock && !s.connecting) await releaseLease(s);
        continue;
      }

      if (!s.held && !(await acquireLease(s))) continue; // another instance owns it

      if (s.status === 'connected') {
        if (s.linkDirty && s.user) {
          try { await connectionsDb.markLinked(s.id, s.user.phone); s.linkDirty = false; } catch { /* retry next cycle */ }
        }
        continue;
      }
      if (s.connecting || s.status === 'connecting') continue;
      if (safety.isConnectBlocked(s.id)) continue;   // forbidden by WhatsApp: no reconnecting
      if (!s.bootScheduled && !s.pairing && r.linkState === 'linked' && s.status === 'disconnected') {
        s.bootScheduled = true;
        s.nextAttemptAt = Math.max(s.nextAttemptAt === Infinity ? 0 : s.nextAttemptAt, nextBootSlot());
      }
      if (Date.now() < s.nextAttemptAt) continue;

      await connectSocket(s.id).catch(() => {}); // already logged inside
    }

    enforceLeaseDeadlines();
  } catch (err) {
    log.warn('Connection supervisor could not finish a cycle.', { code: err && err.code, message: err && err.message });
    enforceLeaseDeadlines();
  }
}

async function tick() {
  if (stopping) return;
  if (ticking) { tickAgain = true; return; }
  ticking = true;
  try {
    do {
      tickAgain = false;
      await tickOnce();
    } while (tickAgain && !stopping);
  } finally {
    ticking = false;
  }
}

function startSupervisor() {
  if (tickTimer || stopping) return;
  tickTimer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  tick().catch(() => {});
}

// ── Graceful shutdown ─────────────────────────────────────────────────
// Close sockets without logging out, let queued credential writes and webhook
// events finish, then release every lease so the new instance can take over
// immediately instead of waiting for expiry.
async function stopAll() {
  stopping = true;
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }

  // Every pending message batch is delivered now, BEFORE the webhook queue is
  // flushed below, so a normal redeploy loses nothing.
  try { batching.flushAll('shutdown'); } catch (err) { log.warn('Could not deliver pending message batches on shutdown.', { message: err && err.message }); }

  const list = Array.from(states.values());
  for (const s of list) { s.pairing = false; stopSocket(s); }

  await Promise.all(list.map(s => (s.authStore ? s.authStore.flush().catch(() => {}) : null)));
  await webhook.flush(8_000);
  await safety.flushAll().catch(() => {});   // counters are saved before leases are released
  await autostatus.flushAll().catch(() => {});   // the auto status schedule is saved too
  await takeover.flushAll().catch(() => {});     // and the chat pauses
  await history.flushAll().catch(() => {});      // and the chat history writes still waiting
  for (const s of list) { autostatus.detach(s.id); takeover.detach(s.id); }
  // Key writes that the closing sockets queued while the steps above ran are stored before any lease
  // is released, so the next instance never starts from older Signal keys.
  await Promise.all(list.map(s => (s.authStore ? s.authStore.flush().catch(() => {}) : null)));

  try {
    if (db.isReady()) await leases.releaseAll(OWNER_ID);
  } catch (err) {
    log.warn('Could not release leases on shutdown; they will expire on their own.', { message: err && err.message });
  }
  for (const s of list) { s.held = false; }
}

// Hourly sweep (src/retention.js): the device list cache that WhatsApp's
// library keeps per socket is emptied; it is rebuilt on demand.
function sweepDeviceCaches() {
  let n = 0;
  for (const s of states.values()) {
    const c = s.devicesCache;
    if (!c) continue;
    const k = typeof c.keys === 'function' ? c.keys().length : 0;
    if (k) { n += k; c.flushAll(); }
  }
  return n;
}

// Per-contact repair, started by the owner (never automatic): forgets the stored Signal
// session and the cached device list of ONE contact, so a fresh session is negotiated on
// the next send. Credentials, identity keys, pre-keys and every other contact stay as
// they are. `phone` is digits with the country code.
async function repairContactSession(id, phone) {
  const users = [phone];
  const lid = store.lidForPn(id, `${phone}${jids.PN_SUFFIX}`);
  if (lid) users.push(jids.userPart(lid));
  const names = await listSessionKeys(id, users);
  const s = states.get(id);
  const live = s && s.sock && s.sock.authState && s.sock.authState.keys;
  if (names.length) {
    if (live) {
      // Through the socket's own key store, so its in-memory copy forgets the session as well.
      const del = {};
      for (const n of names) del[n.slice('session-'.length)] = null;
      await live.set({ session: del });
    } else {
      await deleteSessionKeys(id, names);
    }
  }
  if (s && s.authStore) await s.authStore.flush().catch(() => {});
  let devices = 0;
  if (s && s.devicesCache && typeof s.devicesCache.del === 'function') {
    for (const u of users) devices += s.devicesCache.del(u) ? 1 : 0;
  }
  store.addActivity(id, 'session_repair', { chat: `***${String(phone).slice(-4)}`, sessions: names.length });
  return { sessionsRemoved: names.length, deviceListCleared: devices > 0, connected: !!live };
}

module.exports = {
  OWNER_ID, PairingError, sweepDeviceCaches, repairContactSession, _states: states,
  getSock, getConnectionStatus, getRuntimeInfo, getAllLiveStatuses,
  beginPairing, logoutConnection, removeConnection, requestReconnect,
  startSupervisor, stopAll,
};
