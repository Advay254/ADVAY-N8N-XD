'use strict';

// Wiring of the auto status feature: one scheduling Runner (core.js) per
// connection, created only on the instance that holds the connection's lease
// (src/connection.js calls attach() and detach()). This file connects the
// runner to the database, the safety engine, webhooks and the status handler.

const log           = require('../log');
const store         = require('../store');
const webhook       = require('../webhook');
const connectionsDb = require('../db/connections');
const dbPool        = require('../db/pool');
const safety        = require('../safety');
const jids          = require('../jids');
const adb           = require('./db');
const S             = require('./settings');
const { Runner, STATUS_JID } = require('./core');
const { AUTO_STATUS: A }     = require('../safety/constants');

let provider = { getSock: () => null, isConnected: () => false };
function configure(p) { provider = Object.assign({}, provider, p); }

const runners = new Map();   // connection id -> { runner, receipts, dirty, flushing, again, flushTimer, detached }

const row = (connId) => connectionsDb.peek(connId);
const settingsOf = (connId) => { const r = row(connId); return (r && r.autoStatus) || S.defaults(); };

// ── Read receipts ─────────────────────────────────────────────────────
// WhatsApp uses one privacy setting for chats and statuses, and a status view
// only counts when it is on. It is read, never changed, a few times an hour at
// most, and only for connections that have auto viewing switched on.
function readReceipts(connId, entry) {
  const r = entry.receipts;
  const now = Date.now();
  const every = r.value === 'none' ? A.receiptsOffCheckMs : A.receiptsCheckMs;
  if (!r.checking && now - r.at > every && settingsOf(connId).autoView && provider.isConnected(connId)) {
    r.checking = true;
    const t = setTimeout(async () => {
      try {
        const sock = provider.getSock(connId);
        const st = sock && await sock.fetchPrivacySettings(true);
        const v = st && st.readreceipts;
        r.value = v === 'all' ? 'all' : v === 'none' ? 'none' : 'unknown';
        r.at = Date.now();
      } catch (err) {
        r.at = Date.now() - every + 5 * 60_000;   // try again in 5 minutes
        log.debug('Could not read the privacy settings', { message: err && err.message });
      } finally {
        r.checking = false;
        if (entry.runner) entry.runner.schedule();
      }
    }, 5_000 + Math.random() * 25_000);
    if (t.unref) t.unref();
  }
  return r.value;
}

// ── Sending through the safety engine, lowest priority ────────────────
// background: only runs when nothing else is waiting for this connection, so
// replies and manual actions always go first.
function submitView(connId) {
  return async (item, guard) => {
    const job = safety.submit(connId, {
      action: 'statusView', noHealth: true, refundOnFail: true, background: true, priority: 4,
      run: async (sock) => {
        guard();   // checked again right before the view is sent
        return sock.explicit.readMessages([{ remoteJid: STATUS_JID, id: item.id, fromMe: false, participant: item.poster }]);
      },
    });
    return job.promise;
  };
}

function submitLike(connId) {
  return async (item, guard) => {
    const key = { remoteJid: STATUS_JID, id: item.id, participant: item.poster, fromMe: false };
    const job = safety.submit(connId, {
      action: 'statusInteract', background: true, priority: 4,
      run: async (sock) => {
        guard();
        return sock.sendMessage(STATUS_JID, { react: { text: '\u2764\uFE0F', key } }, { statusJidList: [item.poster] });
      },
    });
    return job.promise;
  };
}

// ── Saving items ──────────────────────────────────────────────────────
async function flush(connId, entry) {
  if (entry.flushing) { entry.again = true; return; }
  entry.flushing = true;
  try {
    do {
      entry.again = false;
      if (!dbPool.isReady()) return;
      while (entry.dirtyActions.length) {
        const a = entry.dirtyActions[0];
        try { await adb.saveAction(connId, a); entry.dirtyActions.shift(); }
        catch (err) {
          if (err && err.code === '23503') { entry.dirtyActions.length = 0; break; }
          log.debug('Could not save an auto status action; will retry.', { message: err && err.message });
          return;
        }
      }
      for (const [id, item] of Array.from(entry.dirty)) {
        entry.dirty.delete(id);
        try { await adb.save(connId, item); }
        catch (err) {
          if (err && err.code === '23503') continue;   // the connection was deleted
          if (!entry.dirty.has(id)) entry.dirty.set(id, item);
          log.debug('Could not save an auto status item; will retry.', { message: err && err.message });
          return;
        }
      }
    } while (entry.again);
  } finally {
    entry.flushing = false;
  }
}

function makeStore(connId, entry) {
  return {
    save(item) { entry.dirty.set(item.id, { ...item }); flush(connId, entry).catch(() => {}); },
    saveAction(a) { entry.dirtyActions.push({ ...a }); flush(connId, entry).catch(() => {}); },
    purge(cutoff) { return dbPool.isReady() ? adb.purge(connId, cutoff) : null; },
  };
}

function phoneForJid(connId, jid) {
  const j = jids.bare(jid || '');
  if (jids.isPn(j)) return jids.userPart(j);
  if (jids.isLid(j)) { const pn = store.pnForLid(connId, j); return pn ? jids.userPart(pn) : null; }
  return null;
}

function makeEnv(connId, entry) {
  return {
    settings: () => settingsOf(connId),
    connected: () => provider.isConnected(connId),
    engine: () => safety.autoState(connId),
    readReceipts: () => readReceipts(connId, entry),
    ownPhone: () => { const r = row(connId); return r && r.phoneNumber; },
    phoneForJid: (jid) => phoneForJid(connId, jid),
    submitView: submitView(connId),
    submitLike: submitLike(connId),
  };
}

// ── Lifecycle (called by src/connection.js) ───────────────────────────
// Reloads the pending schedule from the database and starts the loop. Only
// called while this instance holds the connection's lease.
async function attach(connId) {
  if (runners.has(connId)) return;
  const entry = { runner: null, receipts: { value: 'unknown', at: 0, checking: false }, dirty: new Map(), dirtyActions: [], flushing: false, again: false, flushTimer: null, detached: false };
  runners.set(connId, entry);
  let rows = [], actions = [];
  try {
    if (dbPool.isReady()) { rows = await adb.load(connId, A.keepMs); actions = await adb.loadActions(connId, A.keepMs); }
  } catch (err) {
    log.warn('Could not load the auto status schedule; starting empty.', { message: err && err.message });
  }
  if (entry.detached) return;
  entry.runner = new Runner({
    connId,
    env: makeEnv(connId, entry),
    store: makeStore(connId, entry),
    emit: (event, data) => { try { webhook.enqueue(connId, event, data); } catch { /* never break the schedule */ } },
    activity: (type, detail) => store.addActivity(connId, type, detail),
    log,
  });
  entry.runner.load(rows, actions);
  entry.runner.start();
  startPurge();
  entry.flushTimer = setInterval(() => { if (entry.dirty.size) flush(connId, entry).catch(() => {}); }, 30_000);
  if (entry.flushTimer.unref) entry.flushTimer.unref();
}

// Records older than 25 hours are removed from the database for every
// connection, whether or not this instance runs it, now and every 10 minutes.
let purgeTimer = null;
function purgeAll() {
  if (!dbPool.isReady()) return;
  adb.purgeAll(Date.now() - A.keepMs).catch(err => log.debug('Auto status purge failed', { message: err && err.message }));
}
function startPurge() {
  if (purgeTimer) return;
  purgeAll();
  purgeTimer = setInterval(purgeAll, 10 * 60_000);
  if (purgeTimer.unref) purgeTimer.unref();
}

function detach(connId) {
  const entry = runners.get(connId);
  if (!entry) return;
  entry.detached = true;
  if (entry.runner) entry.runner.stop();
  if (entry.flushTimer) clearInterval(entry.flushTimer);
  // Anything not saved yet is written once more, then the entry is dropped.
  flush(connId, entry).catch(() => {});
  runners.delete(connId);
}

async function flushAll() {
  await Promise.all(Array.from(runners.entries()).map(([id, e]) => flush(id, e).catch(() => {})));
}

// ── Events from the status handler ────────────────────────────────────
function onStatus(connId, info) {
  const e = runners.get(connId);
  if (!e || !e.runner) return null;
  try { return e.runner.onStatus(info); }
  catch (err) { log.warn('Auto status intake failed', { message: err && err.message }); return null; }
}

function onDeleted(connId, statusId) {
  const e = runners.get(connId);
  if (!e || !e.runner) return;
  try { e.runner.onDeleted(statusId); }
  catch (err) { log.warn('Auto status deletion handling failed', { message: err && err.message }); }
}

function onSettingsChanged(connId) {
  const e = runners.get(connId);
  if (e && e.runner) e.runner.onSettingsChanged();
}

// ── Reading and saving settings (API) ─────────────────────────────────
async function updateSettings(connRow, V, body) {
  const next = S.validateUpdate(V, body, connRow.autoStatus);
  await connectionsDb.updateAutoStatus(connRow.id, next);
  onSettingsChanged(connRow.id);
  return next;
}

// ── Reports (API) ─────────────────────────────────────────────────────
// A connection not running on this instance is reported from the database.
async function readOnlyRunner(connId) {
  const entry = { receipts: { value: 'unknown', at: 0, checking: false } };
  const r = new Runner({
    connId,
    env: {
      settings: () => settingsOf(connId),
      connected: () => false,
      engine: () => ({ paused: false, slow: false }),
      readReceipts: () => entry.receipts.value,
      ownPhone: () => null,
      submitView: async () => { throw new Error('read only'); },
      submitLike: async () => { throw new Error('read only'); },
    },
  });
  let rows = [], actions = [];
  try { if (dbPool.isReady()) { rows = await adb.load(connId, A.keepMs); actions = await adb.loadActions(connId, A.keepMs); } } catch { /* report what is known */ }
  for (const i of rows) r.items.set(i.id, i);
  r.actions = actions;
  return r;
}

async function summary(connId) {
  const e = runners.get(connId);
  if (e && e.runner) return { ...e.runner.summary(), runningHere: true };
  const r = await readOnlyRunner(connId);
  const out = r.summary();
  if (out.reason && out.reason.code === 'not_connected') {
    out.reason.text = 'This connection is not running on this server right now (it is not linked, or another instance holds it).';
  }
  return { ...out, runningHere: false };
}

async function recent(connId, limit) {
  const e = runners.get(connId);
  const r = e && e.runner ? e.runner : await readOnlyRunner(connId);
  return r.recent(limit);
}

module.exports = {
  configure, attach, detach, flushAll,
  onStatus, onDeleted, onSettingsChanged,
  updateSettings, summary, recent,
  _internals: { runners, readReceipts },
};
