'use strict';

// Self-chat commands. The owner controls the gateway by writing a command in the
// "Message yourself" chat of the connection's own number.
//
// Trust rules (all enforced in consider(), before anything is read):
//   - Off unless switched on for the connection. Off means this module does nothing.
//   - Only messages the owner sent (fromMe) in the chat with the connection's own
//     number are considered. Every other chat is never looked at.
//   - Only a message that starts with the marker (after trimming spaces, case
//     sensitive) is a command. Any other message is not parsed, logged, stored or
//     counted, and everything about it stays exactly as it was.
//   - A message sent by this gateway is never a command (its id is in the sent-id
//     record of the takeover module).
//   - A command older than 2 minutes is ignored, and one message id runs once.
//   - At most 30 commands per hour per connection; the rest are ignored silently.
//
// Replies are plain text to the same chat, sent through the safety engine as a light,
// background action with its own bucket (60 a day) that also counts toward the
// daily message total. Nothing is stored in the database by this module.

const jids          = require('../jids');
const store         = require('../store');
const log           = require('../log');
const connectionsDb = require('../db/connections');
const safety        = require('../safety');
const takeover      = require('../takeover');
const { SELFCMD: K } = require('../safety/constants');
const { BY_WORD }   = require('./commands');
const S             = require('./settings');

const HOUR = 60 * 60 * 1000;
const states = new Map();   // connection id -> { seen: Map(id -> time), times: [ms], lists, chain }

function st(connId) {
  let s = states.get(connId);
  if (!s) { s = { seen: new Map(), times: [], lists: {}, chain: Promise.resolve() }; states.set(connId, s); }
  return s;
}

const settingsOf = (connId) => {
  const r = connectionsDb.peek(connId);
  return (r && r.selfCommands) || S.defaults();
};
const isOn = (connId) => settingsOf(connId).enabled === true;

// ── Reading the message ───────────────────────────────────────────────
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage', 'editedMessage'];
function textOf(content) {
  let c = content;
  for (let i = 0; c && i < 5; i++) {
    const w = WRAPPERS.find(k => c[k] && c[k].message);
    if (!w) break;
    c = c[w].message;
  }
  if (!c) return '';
  if (typeof c.conversation === 'string') return c.conversation;
  if (c.extendedTextMessage && typeof c.extendedTextMessage.text === 'string') return c.extendedTextMessage.text;
  return '';
}

const tsMs = (t) => {
  const n = Number(t && typeof t === 'object' && typeof t.toNumber === 'function' ? t.toNumber() : t);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
};

// Is this the chat with the connection's own number? Both address forms (phone
// number and lid) are compared, using the mapping the gateway has learned.
function ownForms(connId, sock) {
  const out = new Set();
  const add = (j) => { const b = jids.bare(j || ''); if (b) out.add(b); };
  add(sock && sock.user && sock.user.id);
  add(sock && sock.user && sock.user.lid);
  const row = connectionsDb.peek(connId);
  const digits = row && row.phoneNumber ? String(row.phoneNumber).replace(/\D/g, '') : '';
  if (digits) add(`${digits}${jids.PN_SUFFIX}`);
  for (const j of Array.from(out)) {
    try { const l = store.lidForPn(connId, j); if (l) add(l); } catch { /* optional */ }
    try { const p = store.pnForLid(connId, j); if (p) add(p); } catch { /* optional */ }
  }
  return out;
}
function isOwnChat(connId, sock, key) {
  const jid = jids.bare(key.remoteJid || '');
  if (!jids.isIndividual(jid)) return false;
  const mine = ownForms(connId, sock);
  if (!mine.size) return false;
  if (mine.has(jid)) return true;
  const alt = jids.bare(key.remoteJidAlt || '');
  return !!alt && mine.has(alt);
}

// ── The entry point used by the message handler ───────────────────────
// Returns true when the message is a command of the owner and so must not go on to
// the normal handling (no webhook event, no history). Returns false for everything else.
function consider(connId, sock, message, type) {
  try {
    if (!message || !message.key || !message.key.fromMe || !message.message) return false;
    if (type !== 'notify' && type !== 'append') return false;
    if (!isOn(connId)) return false;
    if (!isOwnChat(connId, sock, message.key)) return false;          // before any text is read
    const cfg = settingsOf(connId);
    const text = textOf(message.message).trim();
    if (!text || !text.startsWith(cfg.marker)) return false;           // not a command: untouched
    const id = message.key.id;
    if (takeover.isOwn(connId, id)) return false;                       // sent by this gateway

    const now = Date.now();
    const at = tsMs(message.messageTimestamp);
    if (at !== null && now - at > K.maxAgeMs) return true;              // too old: ignored
    const s = st(connId);
    if (id) {
      if (s.seen.has(id)) return true;                                  // already handled
      s.seen.set(id, now);
      while (s.seen.size > K.seenMax) s.seen.delete(s.seen.keys().next().value);
    }
    s.times = s.times.filter(t => now - t < HOUR);
    if (s.times.length >= K.commandsPerHour) return true;              // hourly limit: ignored silently
    s.times.push(now);

    const to = message.key.remoteJid;
    s.chain = s.chain.then(() => run(connId, sock, to, text, id, cfg.marker)).catch(err => {
      log.warn('A self-chat command failed.', { message: err && err.message });
    });
    return true;
  } catch (err) {
    log.warn('Self-chat command check failed.', { message: err && err.message });
    return false;
  }
}

// ── Running a command ─────────────────────────────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const last4 = (p) => (p ? `***${String(p).slice(-4)}` : undefined);

function parse(text, marker) {
  const rest = text.slice(marker.length).trim();
  const tokens = rest ? rest.split(/\s+/) : [];
  const word = (tokens.shift() || 'help').toLowerCase();
  return { word, args: tokens };
}

async function run(connId, sock, to, text, id, marker) {
  // The echo of a gateway send can arrive a moment before its id is recorded.
  await sleep(K.graceMs);
  if (takeover.isOwn(connId, id)) return;
  if (!isOn(connId)) return;
  const s = st(connId);
  const ctx = {
    connId, marker,
    row: () => connectionsDb.peek(connId),
    now: () => Date.now(),
    list: (kind) => { const l = s.lists[kind]; return l && Date.now() - l.at <= K.listValidMs ? l.items : null; },
    setList: (kind, items) => { s.lists[kind] = { at: Date.now(), items: items.slice() }; },
  };
  const { word, args } = parse(text, marker);
  const cmd = BY_WORD.get(word);
  let out;
  if (!cmd) {
    out = { result: 'refused', text: `Unknown command "${word.slice(0, 20)}". Send ${marker}help for the list.` };
  } else {
    try { out = await cmd.run(ctx, args); }
    catch (err) {
      log.warn('A self-chat command raised an error.', { command: cmd.name, message: err && err.message });
      out = { result: 'error', text: 'That command failed. Try again in a moment.' };
    }
  }
  store.addActivity(connId, 'selfcmd', { command: cmd ? cmd.name : 'unknown', result: out.result, target: last4(out.target) });
  reply(connId, replyTarget(sock, to), out.text, marker);
}

// Replies go to the connection's own phone-number address (the form Baileys encrypts for the
// owner's other devices), even when the command arrived under the lid form of the same chat.
function replyTarget(sock, received) {
  try {
    const own = jids.bare((sock && sock.user && sock.user.id) || '');
    if (jids.isPn(own)) return own;
  } catch { /* fall back to the address the command came from */ }
  return received;
}

// A reply never starts with the marker, so it can never be taken for a command.
function reply(connId, to, text, marker) {
  let body = String(text || '').trim();
  if (!body) return;
  if (body.startsWith(marker)) body = `Reply: ${body}`;
  try {
    const job = safety.submit(connId, {
      action: 'selfReply', to, background: true, priority: 4, noHealth: true,
      run: (sock) => sock.sendMessage(to, { text: body }),
    });
    job.promise.catch(() => {});
  } catch { /* a limit or a closed connection: the reply is dropped silently */ }
}

// ── Housekeeping ──────────────────────────────────────────────────────
function sweep(now = Date.now()) {
  let removed = 0;
  for (const [connId, s] of Array.from(states.entries())) {
    for (const [id, t] of s.seen) if (now - t > 10 * 60_000) { s.seen.delete(id); removed++; }
    const before = s.times.length;
    s.times = s.times.filter(t => now - t < HOUR);
    removed += before - s.times.length;
    for (const k of Object.keys(s.lists)) if (now - s.lists[k].at > K.listValidMs) { delete s.lists[k]; removed++; }
    if (!s.seen.size && !s.times.length && !Object.keys(s.lists).length) states.delete(connId);
  }
  return removed;
}
function drop(connId) { states.delete(connId); }

module.exports = { consider, isOn, sweep, drop, _internals: { states, textOf, parse, isOwnChat, replyTarget } };
