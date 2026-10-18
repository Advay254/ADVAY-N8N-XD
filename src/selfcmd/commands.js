'use strict';

// The list of self-chat commands. This is the ONE place that defines the command
// words, their aliases and their examples. The help reply, the dashboard card
// (through GET /selfcmd/settings) and the README table are all built from it.
//
// A handler gets (ctx, args) and returns { result: 'done' | 'refused' | 'error',
// text, target? }. `text` is the reply (plain words, no emoji). `target` is a
// phone number the command acted on; it is shown in the activity list as its last
// 4 digits only.

const jids          = require('../jids');
const V             = require('../validate');
const connectionsDb = require('../db/connections');
const dbPool        = require('../db/pool');
const { TAKEOVER: T } = require('../safety/constants');

const done    = (text, target) => ({ result: 'done', text, target });
const refused = (text, target) => ({ result: 'refused', text, target });
const failed  = (text) => ({ result: 'error', text });

const PHONE_HELP = 'a phone number with the country code, digits only, for example 254712345678';

// ── Small helpers ─────────────────────────────────────────────────────
function cleanPhone(v) {
  const digits = String(v == null ? '' : v).replace(/[\s\-().+]/g, '');
  return /^\d{7,15}$/.test(digits) ? digits : null;
}

// A phone number, or (for convenience) a list number from the last paused or
// humanonly reply, valid for 10 minutes. List numbers have at most 3 digits, a
// phone number at least 7, so the two can never be confused.
function resolveNumber(ctx, token, kind) {
  const t = String(token || '').trim();
  if (!t) return { error: `A number is missing. Give ${PHONE_HELP}.` };
  if (/^\d{1,3}$/.test(t)) {
    const list = ctx.list(kind);
    if (!list) return { error: `There is no active list. Send ${ctx.marker}${kind === 'paused' ? 'paused' : 'humanonly list'} first (a list stays valid for 10 minutes), or give ${PHONE_HELP}.` };
    const n = Number(t);
    if (n < 1 || n > list.length) return { error: `The list has ${list.length} entr${list.length === 1 ? 'y' : 'ies'}. Choose a number from 1 to ${list.length}.` };
    return { phone: list[n - 1] };
  }
  const p = cleanPhone(t);
  if (!p) return { error: `"${t.slice(0, 40)}" is not a valid number. Use ${PHONE_HELP}.` };
  return { phone: p };
}

const isOwnNumber = (ctx, phone) => {
  const own = ctx.row() && ctx.row().phoneNumber;
  return !!own && String(own).replace(/\D/g, '') === phone;
};

function parseDuration(token) {
  const m = /^(\d{1,4})([mh])$/i.exec(String(token || '').trim());
  if (!m) return null;
  return Number(m[1]) * (m[2].toLowerCase() === 'h' ? 60 : 1);
}

function span(ms) {
  const mins = Math.max(1, Math.ceil(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
const clock = (ms) => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
const endsText = (until, now) => `in ${span(until - now)} (${clock(until)})`;

const needDb = () => (dbPool.isReady() ? null : failed('The database is not available right now, so this command cannot run. Try again in a moment.'));
const onOff = (v) => (v === 'on' ? true : v === 'off' ? false : null);

// ── Handlers ──────────────────────────────────────────────────────────
function help(ctx) {
  const lines = [`Self-chat commands (every command starts with ${ctx.marker}):`];
  for (const c of COMMANDS) for (const u of c.usage) lines.push(`${ctx.marker}${u}`);
  lines.push('Example: ' + ctx.marker + COMMANDS.find(c => c.name === 'pause').examples[0]);
  return done(lines.join('\n'));
}

function status(ctx) {
  const safety = require('../safety');
  const d = safety.describe(ctx.connId);
  const row = ctx.row() || {};
  const u = d.usage || {};
  const h = d.health || {};
  const takeover = require('../takeover');
  const slow = h.slowdownFactor > 1 ? `slowed down (x${h.slowdownFactor})` : 'normal speed';
  const lines = [
    'Status',
    'Connection: connected',
    `Health: ${h.rating || 'unknown'}, ${slow}`,
    `Messages today: ${u.messagesPerDay ? u.messagesPerDay.used : 0} of ${u.messagesPerDay ? u.messagesPerDay.limit : 0}`,
    `Cold outreach today: ${u.coldOutreachPerDay ? u.coldOutreachPerDay.used : 0} of ${u.coldOutreachPerDay ? u.coldOutreachPerDay.limit : 0}`,
    `Protected pause: ${h.pausedUntil ? 'active until ' + h.pausedUntil : 'none'}`,
    `Auto status viewing: ${row.autoStatus && row.autoStatus.autoView ? 'on' : 'off'}`,
    `Chats paused for takeover: ${takeover.list(ctx.connId).length}`,
  ];
  return done(lines.join('\n'));
}

function pause(ctx, args) {
  const takeover = require('../takeover');
  if (!args.length) return refused(`Usage: ${ctx.marker}pause <number> [30m|2h]. The number is ${PHONE_HELP}.`);
  const r = resolveNumber(ctx, args[0], 'paused');
  if (r.error) return refused(r.error);
  if (isOwnNumber(ctx, r.phone)) return refused('That is your own number. A chat with yourself is never paused.', r.phone);
  const cfg = takeover.settingsOf(ctx.connId);
  let minutes = cfg.pauseMinutes;
  if (args[1] !== undefined) {
    minutes = parseDuration(args[1]);
    if (minutes === null) return refused(`"${String(args[1]).slice(0, 20)}" is not a valid duration. Use a number followed by m or h, for example 30m or 2h.`, r.phone);
    if (minutes < T.pauseMinMin || minutes > T.pauseMaxMin) return refused(`The duration must be from ${T.pauseMinMin}m to ${T.pauseMaxMin / 60}h (${T.pauseMaxMin}m).`, r.phone);
  }
  if (args.length > 2) return refused(`Too many words. Usage: ${ctx.marker}pause <number> [30m|2h].`, r.phone);
  if (!takeover.isOn(ctx.connId)) return refused(`Human takeover is off for this connection, so a pause would have no effect. Send ${ctx.marker}takeover on first.`, r.phone);
  const res = takeover.startPause(ctx.connId, `${r.phone}${jids.PN_SUFFIX}`, { minutes, reason: 'self_command' });
  return done(`Paused ${r.phone}, ${endsText(res.pause.until, ctx.now())}. The bot stays silent in that chat until then. Send ${ctx.marker}resume ${r.phone} to end it earlier.`, r.phone);
}

function resume(ctx, args) {
  const takeover = require('../takeover');
  if (!args.length) return refused(`Usage: ${ctx.marker}resume <number|list number|all>.`);
  if (args.length > 1) return refused(`Too many words. Usage: ${ctx.marker}resume <number|list number|all>.`);
  if (args[0].toLowerCase() === 'all') {
    const n = takeover.resumeAll(ctx.connId, 'manual');
    return done(n ? `Resumed ${n} chat${n === 1 ? '' : 's'}.` : 'No chats were paused.');
  }
  const r = resolveNumber(ctx, args[0], 'paused');
  if (r.error) return refused(r.error);
  const ok = takeover.resume(ctx.connId, `${r.phone}${jids.PN_SUFFIX}`, 'manual');
  return done(ok ? `Resumed ${r.phone}. The bot answers that chat again.` : `${r.phone} was not paused.`, r.phone);
}

function paused(ctx) {
  const takeover = require('../takeover');
  const list = takeover.list(ctx.connId).filter(c => c.phone);
  ctx.setList('paused', list.map(c => c.phone));
  if (!list.length) return done('No chats are paused.');
  const now = ctx.now();
  const lines = [`Paused chats (${list.length}):`];
  list.forEach((c, i) => lines.push(`${i + 1}. ${c.phone} ends ${endsText(new Date(c.endsAt).getTime(), now)}`));
  lines.push(`Resume one with ${ctx.marker}resume 1, or all with ${ctx.marker}resume all.`);
  return done(lines.join('\n'));
}

async function humanonly(ctx, args) {
  const takeover = require('../takeover');
  const sub = (args[0] || '').toLowerCase();
  const current = (takeover.settingsOf(ctx.connId).humanOnly || []).slice();
  if (sub === 'list') {
    ctx.setList('humanonly', current);
    if (!current.length) return done('The human-only list is empty.');
    const lines = [`Human-only numbers (${current.length}):`];
    current.forEach((p, i) => lines.push(`${i + 1}. ${p}`));
    lines.push(`Remove one with ${ctx.marker}humanonly remove 1.`);
    return done(lines.join('\n'));
  }
  if (sub !== 'add' && sub !== 'remove') return refused(`Usage: ${ctx.marker}humanonly add <number>, ${ctx.marker}humanonly remove <number|list number>, or ${ctx.marker}humanonly list.`);
  if (args.length !== 2) return refused(`Usage: ${ctx.marker}humanonly ${sub} <number${sub === 'remove' ? '|list number' : ''}>. The number is ${PHONE_HELP}.`);
  const r = resolveNumber(ctx, args[1], 'humanonly');
  if (r.error) return refused(r.error);
  if (sub === 'add' && isOwnNumber(ctx, r.phone)) return refused('That is your own number.', r.phone);
  const blocked = needDb(); if (blocked) return blocked;
  let next;
  if (sub === 'add') {
    if (current.includes(r.phone)) return done(`${r.phone} is already on the human-only list.`, r.phone);
    next = current.concat(r.phone);
  } else {
    if (!current.includes(r.phone)) return done(`${r.phone} is not on the human-only list.`, r.phone);
    next = current.filter(p => p !== r.phone);
  }
  try {
    await takeover.updateSettings(ctx.row(), V, { humanOnly: next });
  } catch (e) { return refused(e && e.expose ? e.message : 'The list could not be changed.', r.phone); }
  return done(sub === 'add'
    ? `Added ${r.phone} to the human-only list. The bot never answers that number.`
    : `Removed ${r.phone} from the human-only list.`, r.phone);
}

async function autostatus(ctx, args) {
  const v = onOff((args[0] || '').toLowerCase());
  if (v === null || args.length !== 1) return refused(`Usage: ${ctx.marker}autostatus on or ${ctx.marker}autostatus off.`);
  const blocked = needDb(); if (blocked) return blocked;
  const as = require('../autostatus');
  try { await as.updateSettings(ctx.row(), V, { autoView: v, autoLike: v }); }
  catch (e) { return refused(e && e.expose ? e.message : 'Auto status could not be changed.'); }
  if (!v) return done('Auto status viewing and liking are off.');
  let note = '';
  try {
    const s = await as.summary(ctx.connId);
    if (s && s.active === false && s.reason) note = ` It is not active right now: ${s.reason.text}`;
  } catch { /* the switch is still saved */ }
  return done(`Auto status viewing and liking are on. Every ceiling and rule still applies.${note}`);
}

async function flag(ctx, args, mod, label, offText, onText) {
  const v = onOff((args[0] || '').toLowerCase());
  if (v === null || args.length !== 1) return refused(`Usage: ${ctx.marker}${label} on or ${ctx.marker}${label} off.`);
  const blocked = needDb(); if (blocked) return blocked;
  try { await mod.updateSettings(ctx.row(), V, { enabled: v }); }
  catch (e) { return refused(e && e.expose ? e.message : 'That setting could not be changed.'); }
  return done(v ? onText : offText);
}
const batching = (ctx, args) => flag(ctx, args, require('../batching'), 'batching', 'Message batching is off.', 'Message batching is on.');
const takeoverCmd = (ctx, args) => flag(ctx, args, require('../takeover'), 'takeover', 'Human takeover is off. All paused chats were resumed.', 'Human takeover is on. When you reply to a person from your phone, the bot pauses in that chat.');

// ── The list ──────────────────────────────────────────────────────────
const COMMANDS = Object.freeze([
  { name: 'help',      aliases: ['?'],       usage: ['help'],                                  examples: ['help'],                         summary: 'List the commands.', run: help },
  { name: 'status',    aliases: [],          usage: ['status'],                                examples: ['status'],                       summary: 'Connection, health, usage today, protected pause, auto status and paused chats.', run: status },
  { name: 'pause',     aliases: ['stop'],    usage: ['pause <number> [30m|2h]'],               examples: ['pause 254712345678 2h'],        summary: 'Pause the bot in one chat for a while (5m to 24h). Needs human takeover to be on.', run: pause },
  { name: 'resume',    aliases: ['start'],   usage: ['resume <number|list number|all>'],       examples: ['resume 254712345678', 'resume 2', 'resume all'], summary: 'Resume one paused chat, or every paused chat.', run: resume },
  { name: 'paused',    aliases: [],          usage: ['paused'],                                examples: ['paused'],                       summary: 'List the chats paused now, numbered, with when each ends.', run: paused },
  { name: 'humanonly', aliases: [],          usage: ['humanonly add <number>', 'humanonly remove <number|list number>', 'humanonly list'], examples: ['humanonly add 254712345678', 'humanonly remove 1', 'humanonly list'], summary: 'Manage the numbers the bot never answers.', run: humanonly },
  { name: 'autostatus', aliases: [],         usage: ['autostatus on|off'],                     examples: ['autostatus on'],                summary: 'Switch automatic status viewing and liking.', run: autostatus },
  { name: 'batching',  aliases: [],          usage: ['batching on|off'],                       examples: ['batching on'],                  summary: 'Switch message batching.', run: batching },
  { name: 'takeover',  aliases: [],          usage: ['takeover on|off'],                       examples: ['takeover on'],                  summary: 'Switch human takeover.', run: takeoverCmd },
]);

// command word (lower case) -> command
const BY_WORD = new Map();
for (const c of COMMANDS) { BY_WORD.set(c.name, c); for (const a of c.aliases) BY_WORD.set(a, c); }

// The public description of the list: what the API, the dashboard and the README show.
function describe() {
  return COMMANDS.map(c => ({ name: c.name, aliases: c.aliases.slice(), usage: c.usage.slice(), examples: c.examples.slice(), summary: c.summary }));
}

module.exports = { COMMANDS, BY_WORD, describe, resolveNumber, parseDuration, cleanPhone, PHONE_HELP };
