'use strict';

// Per-connection safety engine. EVERY outbound WhatsApp action that can get a
// number restricted passes through submit() in this module.
//
// What it does, per connection (never shared between connections):
//   - Warm-up: daily limits that grow with the age of the connection, up to
//     hard ceilings fixed in constants.js. Limits can only be lowered by the
//     connection's "limitScale" setting, never raised.
//   - Replies are cheap, cold outreach is expensive. A reply (the recipient
//     messaged in the last 24 hours) only counts towards the overall message
//     limits. Cold outreach (this connection starts a conversation with a number
//     that is not a saved contact, has no chat on the phone and has not messaged
//     this connection) has its own small daily cap, a registration check, slower
//     pacing, and no second message until the number replies.
//   - Human-like timing: randomized gaps between sends, typing presence in
//     proportion to the text length, never perfectly regular intervals.
//   - Duplicate and bulk rules: the same text to the same person within a
//     minute is refused, and the same text to more than a handful of new
//     people within an hour is stopped.
//   - Anything that cannot go out right now is queued (bounded). Requests wait
//     up to about 25 seconds, then answer 202 with a queue id and a webhook
//     event when the send finishes. A used-up daily limit or a full queue
//     answers 429 with Retry-After. Every answer names the rule involved.
//   - Health signals slow the connection down automatically; only serious
//     signals start a protected pause of a few hours.
//   - Counters, known senders and pause state are saved to the database
//     (table gw_safety_state, created automatically) so a redeploy does not
//     reset them. If the database is unavailable the engine still works from
//     memory.

const crypto = require('crypto');
const C      = require('./constants');
const log    = require('../log');
const store  = require('../store');
const jids   = require('../jids');

// ── Errors ────────────────────────────────────────────────────────────
class SafetyRejection extends Error {
  // The message is written for the caller and is safe to return.
  constructor({ status = 429, rule, message, retryAfterMs = 0, details = {} }) {
    super(message);
    this.name = 'SafetyRejection';
    this.statusCode = status;
    this.expose = true;
    this.safety = true;
    this.rule = rule;
    this.retryAfterMs = retryAfterMs;
    this.details = details;
  }
}

// ── Wiring (set by connection.js, avoids a circular import) ───────────
let provider = { getSock: () => null, isConnected: () => false };
function configure(p) { provider = Object.assign({}, provider, p); }

// ── Helpers ───────────────────────────────────────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand  = (min, max) => min + Math.random() * (max - min);
const between = (range) => Math.round(rand(range[0], range[1]));
const retrySeconds = (ms) => Math.max(1, Math.ceil(ms / 1000));

function countWithin(arr, windowMs, now) {
  const cutoff = now - windowMs;
  let n = 0;
  for (let i = arr.length - 1; i >= 0 && arr[i] > cutoff; i--) n++;
  return n;
}
function pruneOlder(arr, windowMs, now) {
  const cutoff = now - windowMs;
  let i = 0;
  while (i < arr.length && arr[i] <= cutoff) i++;
  if (i) arr.splice(0, i);
}
// Moment at which `n` more entries fit under `limit` within the window.
function fitsAt(arr, windowMs, limit, n, now) {
  const inWindow = countWithin(arr, windowMs, now);
  const over = inWindow + n - limit;
  if (over <= 0) return now;
  const idx = arr.length - inWindow + over - 1;
  return (arr[idx] || now) + windowMs;
}

// ── Limits ────────────────────────────────────────────────────────────
function stageFor(ageDays) {
  for (const s of C.WARMUP_SCHEDULE) {
    if (ageDays >= s.fromDay && (s.toDay === null || ageDays <= s.toDay)) return s;
  }
  return C.WARMUP_SCHEDULE[C.WARMUP_SCHEDULE.length - 1];
}

function computeLimits(stage, userScale) {
  const E = C.CEILINGS;
  const f = stage.messagesPerDay / E.messagesPerDay;
  const scaled = (ceiling) => Math.max(Math.ceil(ceiling * C.FLOOR_FRACTION), Math.round(ceiling * f));
  const lim = {
    messagesPerDay:           stage.messagesPerDay,
    firstContactPerDay:       stage.firstContactPerDay,
    messagesPerMinute:        scaled(E.messagesPerMinute),
    messagesPerHour:          Math.round(stage.messagesPerDay * E.messagesPerHourFraction),
    numberChecksPerHour:      scaled(E.numberChecksPerHour),
    lookupsPerDay:            scaled(E.lookupsPerDay),
    reactionsPerDay:          scaled(E.reactionsPerDay),
    statusPostsPerDay:        scaled(E.statusPostsPerDay),
    statusViewsPerDay:        scaled(E.statusViewsPerDay),
    statusInteractionsPerDay: scaled(E.statusInteractionsPerDay),
    groupsCreatedPerDay:      scaled(E.groupsCreatedPerDay),
    participantsAddedPerDay:  scaled(E.participantsAddedPerDay),
    participantsRemovedPerDay: scaled(E.participantsRemovedPerDay),
    queueLength:              scaled(E.queueLength),
    selfRepliesPerDay:        C.SELFCMD.repliesPerDay,
  };
  const s = Math.min(1, Math.max(0.1, Number.isFinite(Number(userScale)) && Number(userScale) > 0 ? Number(userScale) : 1));
  if (s < 1) for (const k of Object.keys(lim)) lim[k] = Math.max(1, Math.floor(lim[k] * s));
  // A limit can never exceed its ceiling, whatever happened above.
  const caps = {
    messagesPerDay: E.messagesPerDay, firstContactPerDay: E.firstContactPerDay,
    messagesPerMinute: E.messagesPerMinute, messagesPerHour: Math.round(E.messagesPerDay * E.messagesPerHourFraction),
    numberChecksPerHour: E.numberChecksPerHour, lookupsPerDay: E.lookupsPerDay, reactionsPerDay: E.reactionsPerDay,
    statusPostsPerDay: E.statusPostsPerDay, statusViewsPerDay: E.statusViewsPerDay,
    statusInteractionsPerDay: E.statusInteractionsPerDay, groupsCreatedPerDay: E.groupsCreatedPerDay,
    participantsAddedPerDay: E.participantsAddedPerDay, participantsRemovedPerDay: E.participantsRemovedPerDay,
    queueLength: E.queueLength, selfRepliesPerDay: C.SELFCMD.repliesPerDay,
  };
  for (const k of Object.keys(caps)) lim[k] = Math.min(lim[k], caps[k]);
  // Numbers seen only through a shared group get half of the cold outreach cap,
  // rounded up and never below 2 (never above the cap itself). Messages to them
  // also count inside the normal cold outreach cap.
  lim.groupColdOutreachPerDay = Math.min(lim.firstContactPerDay, Math.max(2, Math.ceil(lim.firstContactPerDay / 2)));
  lim.coldOutreachPerDay = lim.firstContactPerDay;   // clearer name for the same limit
  return lim;
}

// ── Action table ──────────────────────────────────────────────────────
// bucket: usage array; window; limit key; rule name; lane.
const ACTIONS = {
  message:        { lane: 'send',   gap: null,         buckets: ['messages'] },
  reaction:       { lane: 'send',   gap: 'light',      buckets: ['reaction'] },
  statusPost:     { lane: 'send',   gap: 'statusPost', buckets: ['statusPost'] },
  statusView:     { lane: 'send',   gap: 'light',      buckets: ['statusView'] },
  statusInteract: { lane: 'send',   gap: 'light',      buckets: ['statusInteract'] },
  groupCreate:    { lane: 'send',   gap: 'group',      buckets: ['groupCreate'] },
  groupAdd:       { lane: 'send',   gap: 'group',      buckets: ['groupAdd'] },
  groupRemove:    { lane: 'send',   gap: 'group',      buckets: ['groupRemove'] },
  numberCheck:    { lane: 'lookup', gap: 'lookup',     buckets: ['numberCheck'] },
  lookup:         { lane: 'lookup', gap: 'lookup',     buckets: ['lookup'] },
  // Plain-text answer to a command written in the owner's own chat (self-chat commands).
  selfReply:      { lane: 'send',   gap: 'light',      buckets: ['selfReply', 'messages'] },
};

const BUCKETS = {
  messages:       { windowMs: C.DAY,  limit: 'messagesPerDay',           rule: 'daily_message_limit',          what: 'messages per day' },
  firstContact:   { windowMs: C.DAY,  limit: 'firstContactPerDay',       rule: 'first_contact_daily_limit',    what: 'cold outreach messages per day' },
  groupCold:      { windowMs: C.DAY,  limit: 'groupColdOutreachPerDay',  rule: 'group_cold_outreach_daily_limit', what: 'cold outreach messages per day to numbers seen only in shared groups' },
  reaction:       { windowMs: C.DAY,  limit: 'reactionsPerDay',          rule: 'reaction_daily_limit',         what: 'reactions per day' },
  statusPost:     { windowMs: C.DAY,  limit: 'statusPostsPerDay',        rule: 'status_post_daily_limit',      what: 'status posts per day' },
  statusView:     { windowMs: C.DAY,  limit: 'statusViewsPerDay',        rule: 'status_view_daily_limit',      what: 'status views per day' },
  statusInteract: { windowMs: C.DAY,  limit: 'statusInteractionsPerDay', rule: 'status_interaction_daily_limit', what: 'status likes, reactions and replies per day' },
  groupCreate:    { windowMs: C.DAY,  limit: 'groupsCreatedPerDay',      rule: 'group_create_daily_limit',     what: 'groups created per day' },
  groupAdd:       { windowMs: C.DAY,  limit: 'participantsAddedPerDay',  rule: 'group_add_daily_limit',        what: 'participants added to groups per day' },
  groupRemove:    { windowMs: C.DAY,  limit: 'participantsRemovedPerDay', rule: 'group_remove_daily_limit',    what: 'participants removed from groups per day' },
  numberCheck:    { windowMs: C.HOUR, limit: 'numberChecksPerHour',      rule: 'number_check_hourly_limit',    what: 'number existence checks per hour' },
  lookup:         { windowMs: C.DAY,  limit: 'lookupsPerDay',            rule: 'lookup_daily_limit',           what: 'profile, about and group lookups per day' },
  selfReply:      { windowMs: C.DAY,  limit: 'selfRepliesPerDay',        rule: 'selfcmd_reply_limit',          what: 'self-chat command replies per day' },
};

const REASONS = {
  pacing:                   'Messages are spaced out at human-like intervals.',
  first_contact_pacing:     'Cold outreach messages (to numbers that are not contacts, have no chat and never messaged you) are spaced further apart than replies.',
  queue_position:           'Waiting behind other queued items for this connection.',
  minute_message_limit:     'The per-minute message limit was reached; this send waits for the next minute.',
  hourly_message_limit:     'The per-hour message limit was reached; this send waits for the next hour.',
  number_check_hourly_limit: 'The per-hour number existence check limit was reached.',
  waiting_for_connection:   'WhatsApp is reconnecting; this send waits until the connection is back.',
  health_slowdown:          'Delays were increased because recent sends showed warning signs.',
};

// Message class -> pacing range in constants.GAPS. Messages to groups use the reply pacing.
const GAP_NAMES = { reply: 'reply', known: 'known', first: 'firstContact', group: 'reply' };

// ── Engine ────────────────────────────────────────────────────────────
const engines = new Map();
let timer = null;
let seq = 0;

function newLane(name) { return { name, jobs: [], running: false, timer: null, lastDoneAt: 0 }; }

class Engine {
  constructor(connId) {
    this.connId = connId;
    this.usage = {};
    for (const k of Object.keys(BUCKETS)) this.usage[k] = [];
    this.inbound = new Map();        // jid -> last inbound timestamp (1 = known from an earlier chat)
    this.fcTargets = new Map();      // cold outreach targets: jid -> { at, replied }, kept 25 hours
    this.groupSeen = new Map();      // jid -> time seen only through a shared group (memory only, 25 hours)
    this.coldQueued = new Map();     // jid -> cold outreach messages waiting in the queue
    this.replyTs = [];
    this.outcomes = [];              // { t, ok }
    this.disconnects = [];
    this.pause = null;               // { since, until, code, reason }
    this.recentFp = new Map();       // "jid|fingerprint" -> timestamp
    this.bulk = new Map();           // fingerprint -> Map(jid -> timestamp)
    this.exists = new Map();         // jid -> { exists, at }
    this.pending = {};               // bucket -> count waiting in the queue
    this.lanes = { send: newLane('send'), lookup: newLane('lookup') };
    this.finished = new Map();       // job id -> summary (bounded)
    this.linkedAtOverride = null;
    this.established = false;       // linked before warm-up existed (no first-linked timestamp): ceiling limits
    this.dirty = false;
    this.lastPersistAt = 0;
    this.loaded = false;
    this.ready = null;
    this.dropped = false;
  }

  // ── Age and limits ──────────────────────────────────────────────────
  linkedAtMs() {
    if (this.linkedAtOverride) return this.linkedAtOverride;
    const row = require('../db/connections').peek(this.connId);
    if (!row || !row.linkedAt) return null;
    const t = new Date(row.linkedAt).getTime();
    return Number.isFinite(t) ? t : null;
  }
  userScale() {
    const row = require('../db/connections').peek(this.connId);
    return row && row.settings ? row.settings.limitScale : 1;
  }
  age(now = Date.now()) {
    const linkedAt = this.linkedAtMs();
    // No first-linked timestamp: treat as established and use the ceiling. This
    // is remembered, because the first reconnect after the upgrade stamps the
    // timestamp with "now", which must not turn an old connection into a new one.
    if (!linkedAt || this.established) return { linkedAt: null, ageDays: null, established: true, stage: stageFor(Infinity) };
    const ageDays = Math.max(1, Math.floor((now - linkedAt) / C.DAY) + 1);
    return { linkedAt, ageDays, established: false, stage: stageFor(ageDays) };
  }
  limits(now = Date.now()) { return computeLimits(this.age(now).stage, this.userScale()); }

  // ── Classification ──────────────────────────────────────────────────
  knownTs(jid) {
    const j = jids.bare(jid);
    let ts = this.inbound.get(j);
    if (ts === undefined && jids.isPn(j)) { const lid = store.lidForPn(this.connId, j); if (lid) ts = this.inbound.get(lid); }
    if (ts === undefined && jids.isLid(j)) { const pn = store.pnForLid(this.connId, j); if (pn) ts = this.inbound.get(pn); }
    return ts;
  }
  // The other written form of a number (phone number or lid), where known.
  forms(jid) {
    const j = jids.bare(jid);
    const out = [j];
    if (jids.isPn(j)) { const l = store.lidForPn(this.connId, j); if (l) out.push(l); }
    else if (jids.isLid(j)) { const p = store.pnForLid(this.connId, j); if (p) out.push(p); }
    return out;
  }
  // A saved contact is a contact record from the phone that carries a saved name.
  // A push name alone (the name a person chose for themselves, seen on a message)
  // does not count.
  isSavedContact(jid) {
    for (const f of this.forms(jid)) {
      const c = store.getContact(f, this.connId);
      if (c && typeof c.name === 'string' && c.name.trim()) return true;
    }
    return false;
  }
  isGroupSeen(jid, now = Date.now()) {
    return this.forms(jid).some(f => { const t = this.groupSeen.get(f); return t !== undefined && now - t < C.EVENT_RETENTION_MS; });
  }
  // Cold outreach (class "first"): not a saved contact, no chat on the phone, never
  // messaged this connection and not on the saved known senders list. Anything
  // unknown or not yet synced counts as cold.
  classify(to, now = Date.now()) {
    const j = jids.bare(to);
    if (!jids.isIndividual(j)) return 'group';
    const ts = this.knownTs(j);
    if (ts === undefined) return this.isSavedContact(j) ? 'known' : 'first';
    return now - ts < C.REPLY_WINDOW_MS ? 'reply' : 'known';
  }
  // The earlier cold message to this number that has not been answered yet:
  // { at } when one was sent in the last 25 hours or is still waiting, else null.
  awaitingReply(to, now = Date.now()) {
    for (const f of this.forms(to)) {
      const t = this.fcTargets.get(f);
      if (t && !t.replied && now - t.at < C.EVENT_RETENTION_MS) return { at: t.at, queued: false };
      if ((this.coldQueued.get(f) || 0) > 0) return { at: null, queued: true };
    }
    return null;
  }

  // ── Health ──────────────────────────────────────────────────────────
  health(now = Date.now()) {
    const H = C.HEALTH;
    if (this.pause && this.pause.until > now) {
      return { rating: 'protected_pause', slowFactor: 1, signals: [{ code: this.pause.code, severity: 'serious', text: this.pause.reason }], pause: this.pause };
    }
    const recent = this.outcomes.filter(o => now - o.t < H.outcomeMaxAgeMs).slice(-H.outcomeWindow);
    const signals = [];
    let serious = null;

    if (recent.length >= H.minSamples) {
      const failed = recent.filter(o => !o.ok).length;
      const rate = failed / recent.length;
      if (rate > H.failureRatePause) {
        serious = { code: 'failure_rate', hours: H.pauseHoursFailures, text: `${Math.round(rate * 100)} percent of the last ${recent.length} sends failed.` };
      } else if (rate > H.failureRateCaution) {
        signals.push({ code: 'failure_rate', severity: 'warning', text: `${Math.round(rate * 100)} percent of the last ${recent.length} sends failed.` });
      }
    }
    let streak = 0;
    for (let i = recent.length - 1; i >= 0 && !recent[i].ok; i--) streak++;
    if (streak >= H.consecutivePause) {
      serious = serious || { code: 'rejected_sends', hours: H.pauseHoursFailures, text: `${streak} sends in a row were rejected.` };
    } else if (streak >= H.consecutiveCaution) {
      signals.push({ code: 'rejected_sends', severity: 'warning', text: `${streak} sends in a row were rejected.` });
    }

    const recentDisc = this.disconnects.filter(t => now - t < H.disconnectWindowMs).length;
    if (recentDisc >= H.disconnectsPause) {
      serious = serious || { code: 'disconnects', hours: H.pauseHoursDisconnects, text: `The connection dropped ${recentDisc} times in ${Math.round(H.disconnectWindowMs / 60000)} minutes.` };
    } else if (recentDisc >= H.disconnectsCaution) {
      signals.push({ code: 'disconnects', severity: 'warning', text: `The connection dropped ${recentDisc} times in ${Math.round(H.disconnectWindowMs / 60000)} minutes.` });
    }

    const fcToday = countWithin(this.usage.firstContact, C.DAY, now);
    if (fcToday >= H.replyRatioMinFirstContacts) {
      const replies = countWithin(this.replyTs, C.DAY, now);
      const ratio = replies / fcToday;
      if (ratio < H.replyRatioCaution) {
        signals.push({ code: 'low_reply_ratio', severity: 'warning', text: `Only ${replies} replies to ${fcToday} cold outreach messages today.` });
      }
    }

    const slowFactor = signals.length ? Math.min(H.slowFactorMax, H.slowFactorCaution + (signals.length - 1)) : 1;
    return { rating: signals.length ? 'caution' : 'good', slowFactor, signals, serious };
  }

  healthSentence(h, now = Date.now()) {
    if (h.rating === 'protected_pause') {
      const mins = Math.max(1, Math.ceil((this.pause.until - now) / 60000));
      return `Sending is paused to protect the number: ${this.pause.reason} It resumes in about ${mins} minute${mins === 1 ? '' : 's'}.`;
    }
    if (h.rating === 'caution') {
      return `Delays between sends are increased by a factor of ${h.slowFactor} because: ${h.signals.map(s => s.text).join(' ')}`;
    }
    return 'No warning signs. Sends go out at normal human-like pacing.';
  }

  evaluate(now = Date.now()) {
    if (this.pause && this.pause.until > now) return;
    const h = this.health(now);
    if (h.serious) this.startPause(h.serious.code, h.serious.text, h.serious.hours);
  }

  startPause(code, text, hours) {
    const now = Date.now();
    if (this.pause && this.pause.until > now && this.pause.until >= now + hours * C.HOUR) return;
    this.pause = { since: now, until: now + hours * C.HOUR, code, reason: text };
    this.dirty = true;
    log.warn('Sending paused to protect the number.', { connection: this.connId, code, hours });
    store.addActivity(this.connId, 'paused', { code, reason: text, until: this.pause.until });
    notify(this.connId, 'connection.paused', { reason: text, code, pausedAt: now, resumesAt: this.pause.until });
    // Queued items cannot be sent during a pause.
    for (const lane of Object.values(this.lanes)) {
      for (const job of lane.jobs.slice()) {
        this.failJob(lane, job, new SafetyRejection({
          status: 429, rule: 'protected_pause', message: `Sending is paused to protect this number: ${text}`,
          retryAfterMs: this.pause.until - now,
        }));
      }
    }
    this.persistSoon();
  }

  checkResume(now = Date.now()) {
    if (this.pause && this.pause.until <= now) {
      const was = this.pause;
      this.pause = null;
      this.outcomes = [];
      this.disconnects = [];
      this.dirty = true;
      store.addActivity(this.connId, 'resumed', { code: was.code });
      notify(this.connId, 'connection.resumed', { code: was.code, pausedAt: was.since });
    }
  }

  assertActive(now = Date.now()) {
    this.checkResume(now);
    if (this.pause && this.pause.until > now) {
      throw new SafetyRejection({
        status: 429, rule: 'protected_pause',
        message: `Sending is paused to protect this number: ${this.pause.reason}`,
        retryAfterMs: this.pause.until - now,
        details: { pausedUntil: new Date(this.pause.until).toISOString() },
      });
    }
  }

  recordOutcome(ok) {
    this.outcomes.push({ t: Date.now(), ok });
    if (this.outcomes.length > C.HEALTH.outcomeWindow) this.outcomes.splice(0, this.outcomes.length - C.HEALTH.outcomeWindow);
    this.dirty = true;
    this.evaluate();
  }

  noteDisconnect(code) {
    const now = Date.now();
    this.disconnects.push(now);
    if (this.disconnects.length > 50) this.disconnects.splice(0, this.disconnects.length - 50);
    this.dirty = true;
    store.addActivity(this.connId, 'disconnected', { code: code || null });
    if (code === 403) {
      this.startPause('forbidden', 'WhatsApp refused the connection (forbidden). Reconnecting has been stopped.', C.HEALTH.pauseHoursForbidden);
    } else if (code === 401) {
      this.startPause('logged_out', 'WhatsApp logged this device out.', C.HEALTH.pauseHoursForbidden);
    } else {
      this.evaluate(now);
    }
  }

  isConnectBlocked(now = Date.now()) {
    return !!(this.pause && this.pause.until > now && this.pause.code === 'forbidden');
  }

  // A newly linked number starts from zero: new age, new counters.
  onFreshLink(at = Date.now()) {
    this.linkedAtOverride = at;
    this.established = false;
    for (const k of Object.keys(this.usage)) this.usage[k] = [];
    this.inbound.clear(); this.fcTargets.clear(); this.groupSeen.clear(); this.replyTs = [];
    this.outcomes = []; this.disconnects = []; this.pause = null;
    this.recentFp.clear(); this.bulk.clear(); this.exists.clear();
    this.dirty = true;
    this.persistSoon();
  }

  // ── Inbound knowledge ───────────────────────────────────────────────
  noteInbound(forms, ts) {
    const at = ts || Date.now();
    let replied = false;
    for (const f of forms) {
      const j = jids.bare(f);
      if (!jids.isIndividual(j)) continue;
      this.inbound.delete(j);
      this.inbound.set(j, at);
      this.groupSeen.delete(j);
      const t = this.fcTargets.get(j);
      if (t && !t.replied) { t.replied = true; replied = true; }
    }
    while (this.inbound.size > C.BOUNDS.inboundJids) this.inbound.delete(this.inbound.keys().next().value);
    if (replied) this.replyTs.push(at);
    this.dirty = true;
  }
  noteKnown(jid, ts) {
    const j = jids.bare(jid);
    if (!jids.isIndividual(j) || this.inbound.has(j)) return;
    // A chat that this gateway started by cold outreach appears as a new chat.
    // That must not make the number known: it stays cold until it replies.
    if (this.awaitingReply(j)) return;
    this.inbound.set(j, ts || 1);
    while (this.inbound.size > C.BOUNDS.inboundJids) this.inbound.delete(this.inbound.keys().next().value);
    this.dirty = true;
  }

  // A number seen only through a shared group (a participant, or the sender of a
  // group message). Memory only, forgotten after 25 hours.
  noteGroupSeen(forms, ts) {
    const at = ts || Date.now();
    for (const f of forms) {
      const j = jids.bare(f);
      if (!jids.isIndividual(j) || this.inbound.has(j)) continue;
      this.groupSeen.delete(j);
      this.groupSeen.set(j, at);
    }
    while (this.groupSeen.size > C.BOUNDS.groupSeen) this.groupSeen.delete(this.groupSeen.keys().next().value);
  }

  // ── Existence cache ─────────────────────────────────────────────────
  cachedExists(jid, now = Date.now()) {
    const e = this.exists.get(jids.bare(jid));
    if (!e) return undefined;
    const ttl = e.exists ? C.EXISTS_CACHE_MS : C.EXISTS_NEGATIVE_CACHE_MS;
    if (now - e.at > ttl) { this.exists.delete(jids.bare(jid)); return undefined; }
    return e.exists;
  }
  cacheExists(jid, exists, now = Date.now()) {
    const j = jids.bare(jid);
    this.exists.delete(j);
    this.exists.set(j, { exists: !!exists, at: now });
    while (this.exists.size > C.EXISTS_CACHE_MAX) this.exists.delete(this.exists.keys().next().value);
  }

  // ── Human takeover (v1.5.2) ─────────────────────────────────────────
  // A message or reaction to a chat that is paused for the human (or whose number
  // is on the human-only list) is refused with the rule chat_paused or
  // human_only. ignorePause (a deliberate send by the owner) skips the check.
  takeoverRefusal(spec, now = Date.now()) {
    if (!spec || spec.ignorePause || !spec.to || (spec.action !== 'message' && spec.action !== 'reaction')) return null;
    const r = require('../takeover').refusalFor(this.connId, spec.to, now);
    if (!r) return null;
    return new SafetyRejection({
      status: 409, rule: r.rule, message: r.message,
      retryAfterMs: r.until ? Math.max(0, r.until - now) : 0,
      details: r.until ? { pausedUntil: new Date(r.until).toISOString() } : {},
    });
  }

  // Fails the sends that are still waiting for a chat, at the moment its pause starts.
  cancelQueuedFor(forms) {
    const want = new Set(forms.map(f => jids.bare(f)));
    const now = Date.now();
    let n = 0;
    for (const lane of Object.values(this.lanes)) {
      for (const job of lane.jobs.slice()) {
        if (!job.spec.to || !want.has(jids.bare(job.spec.to))) continue;
        const err = this.takeoverRefusal(job.spec, now);
        if (err) { this.failJob(lane, job, err); n++; }
      }
    }
    return n;
  }

  // ── Admission (synchronous checks) ──────────────────────────────────
  pendingCount(bucket) { return this.pending[bucket] || 0; }
  queuedTotal() { return this.lanes.send.jobs.length + this.lanes.lookup.jobs.length; }

  bucketsFor(spec, cls, groupCold) {
    const out = [];
    for (const b of ACTIONS[spec.action].buckets) out.push({ bucket: b, n: spec.n || 1 });
    if (spec.action === 'message' && cls === 'first') {
      out.push({ bucket: 'firstContact', n: 1 });
      if (groupCold) out.push({ bucket: 'groupCold', n: 1 });
    }
    return out;
  }

  admit(spec, commit) {
    const def = ACTIONS[spec.action];
    if (!def) throw new Error(`Unknown safety action "${spec.action}".`);
    const now = Date.now();
    this.assertActive(now);
    const paused = this.takeoverRefusal(spec, now);
    if (paused) throw paused;
    const limits = this.limits(now);
    const cls = spec.action === 'message' ? this.classify(spec.to, now) : null;
    const groupCold = cls === 'first' && this.isGroupSeen(spec.to, now);

    // No reply, no second cold message: refused until that number replies. A
    // cold message that is still waiting in the queue counts too.
    if (cls === 'first') {
      const w = this.awaitingReply(spec.to, now);
      if (w) {
        throw new SafetyRejection({
          status: 409, rule: 'awaiting_reply', retryAfterMs: 0,
          message: 'This number has not replied to your earlier message yet. A second message to someone who has not answered is a common reason for restrictions, so it is refused until they reply. Replies to people who messaged you are never affected.',
          details: w.queued
            ? { earlierMessage: 'still waiting in the queue' }
            : { earlierMessageAt: new Date(w.at).toISOString(), recordKeptUntil: new Date(w.at + C.EVENT_RETENTION_MS).toISOString() },
        });
      }
    }

    // Daily and hourly budgets (counting items already waiting in the queue).
    for (const { bucket, n } of this.bucketsFor(spec, cls, groupCold)) {
      const B = BUCKETS[bucket];
      const limit = limits[B.limit];
      if (n > limit) {
        throw new SafetyRejection({
          status: 422, rule: B.rule, retryAfterMs: 0,
          message: `This request needs ${n} of the allowed ${limit} ${B.what}. Split it into smaller requests.`,
          details: { limit, requested: n },
        });
      }
      const arr = this.usage[bucket];
      pruneOlder(arr, B.windowMs, now);
      const used = countWithin(arr, B.windowMs, now);
      const pending = this.pendingCount(bucket);
      if (used + pending + n > limit) {
        const at = fitsAt(arr, B.windowMs, Math.max(0, limit - pending), n, now);
        const wait = Math.max(at - now, pending ? 30_000 : 1000);
        const extra = bucket === 'firstContact' || bucket === 'groupCold' ? ' Replies to people who messaged you are not affected.' : '';
        throw new SafetyRejection({
          status: 429, rule: B.rule, retryAfterMs: wait,
          message: `Limit reached: ${limit} ${B.what} for this connection (${used} used${pending ? `, ${pending} waiting` : ''}).${extra}`,
          details: { limit, used, queued: pending, window: B.windowMs === C.HOUR ? 'hour' : 'day' },
        });
      }
    }

    // Queue length.
    if (this.queuedTotal() >= limits.queueLength) {
      throw new SafetyRejection({
        status: 429, rule: 'queue_full', retryAfterMs: 30_000,
        message: `The send queue for this connection is full (${limits.queueLength} waiting). Slow down and retry.`,
        details: { limit: limits.queueLength, queued: this.queuedTotal() },
      });
    }

    // Duplicate and bulk rules (messages only).
    if (spec.action === 'message' && spec.fingerprint) {
      const to = jids.bare(spec.to);
      if (this.recentFp.size > 2000) this.pruneFingerprints(now);
      const last = this.recentFp.get(`${to}|${spec.fingerprint}`);
      if (last && now - last < C.DUPLICATE_WINDOW_MS) {
        throw new SafetyRejection({
          status: 429, rule: 'duplicate_message', retryAfterMs: C.DUPLICATE_WINDOW_MS - (now - last),
          message: 'The same message was already sent to this recipient within the last minute.',
        });
      }
      if (cls === 'first') {
        const group = this.bulk.get(spec.fingerprint);
        if (group) {
          for (const [j, t] of group) if (now - t >= C.BULK_WINDOW_MS) group.delete(j);
          if (!group.has(to) && group.size >= C.BULK_MAX_RECIPIENTS) {
            const oldest = Math.min(...group.values());
            throw new SafetyRejection({
              status: 429, rule: 'identical_bulk_message', retryAfterMs: Math.max(1000, oldest + C.BULK_WINDOW_MS - now),
              message: `The same message was already sent to ${group.size} different new contacts within the last hour. Sending identical text to many people who have not messaged you is a common reason for restrictions, so it is stopped. Vary the text or wait.`,
              details: { limit: C.BULK_MAX_RECIPIENTS, window: 'hour' },
            });
          }
        }
      }
    }

    if (commit) {
      for (const { bucket, n } of this.bucketsFor(spec, cls, groupCold)) this.pending[bucket] = this.pendingCount(bucket) + n;
      if (cls === 'first') { const k = jids.bare(spec.to); this.coldQueued.set(k, (this.coldQueued.get(k) || 0) + 1); }
      if (spec.action === 'message' && spec.fingerprint) {
        const to = jids.bare(spec.to);
        this.recentFp.set(`${to}|${spec.fingerprint}`, now);
        if (cls === 'first') {
          let g = this.bulk.get(spec.fingerprint);
          if (!g) { g = new Map(); this.bulk.set(spec.fingerprint, g); if (this.bulk.size > 500) this.bulk.delete(this.bulk.keys().next().value); }
          g.set(to, now);
        }
      }
    }
    return { cls, groupCold };
  }

  pruneFingerprints(now) {
    for (const [k, t] of this.recentFp) if (now - t >= C.DUPLICATE_WINDOW_MS) this.recentFp.delete(k);
  }

  // ── Queue ───────────────────────────────────────────────────────────
  submit(rawSpec) {
    const def = ACTIONS[rawSpec.action];
    // Lookups say nothing about the health of the account.
    const spec = def && def.lane === 'lookup' ? Object.assign({ noHealth: true }, rawSpec) : rawSpec;
    const { cls, groupCold } = this.admit(spec, true);
    const now = Date.now();
    const job = {
      id: crypto.randomUUID(),
      seq: ++seq,
      spec, cls, groupCold,
      admittedCls: cls,
      lane: def.lane,
      createdAt: now,
      state: 'queued',
      detached: false,
      waitReason: 'pacing',
      readyAt: now,
      gap: this.sampleGap(spec, cls),
      gapClass: cls,
      result: undefined,
      error: undefined,
      estimatedWaitMs: 0,
    };
    job.priority = this.priorityOf(spec, cls);
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    job.promise.catch(() => {});   // failures are reported through the caller or the webhook
    const lane = this.lanes[def.lane];
    lane.jobs.push(job);
    job.estimatedWaitMs = this.estimate(lane, job, now);
    this.pump(lane);
    return job;
  }

  priorityOf(spec, cls) {
    if (typeof spec.priority === 'number') return spec.priority;   // background work (automatic status viewing) goes last
    if (spec.action === 'message') return cls === 'reply' ? 0 : cls === 'first' ? 3 : 1;
    if (spec.action === 'statusPost' || spec.action === 'groupCreate' || spec.action === 'groupAdd' || spec.action === 'groupRemove') return 2;
    return 1;
  }

  gapRange(spec, cls) {
    const def = ACTIONS[spec.action];
    if (def.gap) return C.GAPS[def.gap];
    return C.GAPS[GAP_NAMES[cls] || 'reply'] || C.GAPS.reply;
  }
  sampleGap(spec, cls) {
    const g = this.gapRange(spec, cls);
    return between(g);
  }

  estimate(lane, job, now) {
    let ahead = 0;
    for (const j of lane.jobs) {
      if (j === job) continue;
      if (j.priority < job.priority || (j.priority === job.priority && j.seq < job.seq)) {
        const r = this.gapRange(j.spec, j.cls);
        ahead += (r[0] + r[1]) / 2;
      }
    }
    let at = now;
    try { at = this.checkReady(job, now, true).at; } catch { /* a failure is reported when the job runs */ }
    return Math.max(0, at - now) + ahead * this.health(now).slowFactor;
  }

  // When may this job run? Throws a SafetyRejection when it never can.
  checkReady(job, now, dryRun) {
    const spec = job.spec;
    const lane = this.lanes[job.lane];
    if (!dryRun) this.checkResume(now);
    if (this.pause && this.pause.until > now) {
      throw new SafetyRejection({ status: 429, rule: 'protected_pause', message: `Sending is paused to protect this number: ${this.pause.reason}`, retryAfterMs: this.pause.until - now });
    }
    const takeoverStop = this.takeoverRefusal(spec, now);
    if (takeoverStop) throw takeoverStop;
    if (now - job.createdAt > C.QUEUE_ITEM_TTL_MS) {
      throw new SafetyRejection({ status: 504, rule: 'queue_expired', message: 'The send waited in the queue too long and was dropped.' });
    }

    const limits = this.limits(now);
    const h = this.health(now);
    let at = now;
    let reason = job.estimatedWaitMs > 0 || lane.jobs.length > 1 ? 'queue_position' : 'pacing';

    if (!provider.isConnected(this.connId)) {
      return { at: now + C.NOT_CONNECTED_RETRY_MS, reason: 'waiting_for_connection' };
    }

    // The class can change while waiting (the person may have replied).
    if (spec.action === 'message') {
      const cls = this.classify(spec.to, now);
      if (cls !== job.cls) {
        job.cls = cls; job.gap = this.sampleGap(spec, cls);
        job.priority = this.priorityOf(spec, cls);
      }
    }

    const gapAt = lane.lastDoneAt + Math.round(job.gap * h.slowFactor);
    if (gapAt > at) {
      at = gapAt;
      reason = h.slowFactor > 1 ? 'health_slowdown' : (spec.action === 'message' && job.cls === 'first' ? 'first_contact_pacing' : 'pacing');
    }

    // Daily budgets: used up now means the item cannot go out.
    for (const { bucket, n } of this.bucketsFor(spec, job.cls, job.groupCold)) {
      const B = BUCKETS[bucket];
      const arr = this.usage[bucket];
      const used = countWithin(arr, B.windowMs, now);
      if (used + n > limits[B.limit]) {
        throw new SafetyRejection({
          status: 429, rule: B.rule, retryAfterMs: Math.max(1000, fitsAt(arr, B.windowMs, limits[B.limit], n, now) - now),
          message: `Limit reached: ${limits[B.limit]} ${B.what} for this connection.`,
          details: { limit: limits[B.limit], used },
        });
      }
    }

    if (spec.action === 'message') {
      const minAt = fitsAt(this.usage.messages, 60_000, limits.messagesPerMinute, 1, now);
      if (minAt > at) { at = minAt; reason = 'minute_message_limit'; }
      const hourAt = fitsAt(this.usage.messages, C.HOUR, limits.messagesPerHour, 1, now);
      if (hourAt > at) { at = hourAt; reason = 'hourly_message_limit'; }
      if (job.cls === 'first' && jids.isPn(jids.bare(spec.to)) && this.cachedExists(spec.to, now) === undefined) {
        const chkAt = fitsAt(this.usage.numberCheck, C.HOUR, limits.numberChecksPerHour, 1, now);
        if (chkAt > at) { at = chkAt; reason = 'number_check_hourly_limit'; }
      }
    }
    return { at, reason };
  }

  pump(lane) {
    if (lane.running || this.dropped) return;
    if (lane.timer) { clearTimeout(lane.timer); lane.timer = null; }
    if (!lane.jobs.length) return;
    const now = Date.now();
    const order = lane.jobs.slice().sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    let wake = Infinity;
    let chosen = null;
    for (const job of order) {
      // Background work never goes ahead of anything else waiting in this lane,
      // not even while a reply is only waiting for its human-like gap.
      if (job.spec.background && lane.jobs.some(j => !j.spec.background)) continue;
      let r;
      try { r = this.checkReady(job, now, false); }
      catch (err) { this.failJob(lane, job, err); continue; }
      job.waitReason = r.reason;
      job.readyAt = r.at;
      if (r.at <= now) { chosen = job; break; }
      wake = Math.min(wake, r.at);
    }
    if (chosen) {
      lane.jobs.splice(lane.jobs.indexOf(chosen), 1);
      lane.running = true;
      this.execute(chosen)
        .catch(() => {})
        .finally(() => { lane.running = false; lane.lastDoneAt = Date.now(); this.pump(lane); });
      return;
    }
    if (wake !== Infinity) {
      lane.timer = setTimeout(() => { lane.timer = null; this.pump(lane); }, Math.max(25, wake - now));
      if (lane.timer.unref) lane.timer.unref();
    }
  }

  releasePending(job) {
    for (const { bucket, n } of this.bucketsFor(job.spec, job.cls, job.groupCold)) {
      this.pending[bucket] = Math.max(0, this.pendingCount(bucket) - n);
    }
    if (job.cls === 'first' && job.spec.action === 'message') {
      const k = jids.bare(job.spec.to);
      const left = (this.coldQueued.get(k) || 0) - 1;
      if (left > 0) this.coldQueued.set(k, left); else this.coldQueued.delete(k);
    }
  }

  // Counts are released with the class the job was ADMITTED under.
  failJob(lane, job, err) {
    const i = lane.jobs.indexOf(job);
    if (i !== -1) lane.jobs.splice(i, 1);
    this.finish(job, 'failed', undefined, err);
  }

  finish(job, state, result, err) {
    if (job.state === 'sent' || job.state === 'failed') return;
    this.releasePending({ spec: job.spec, cls: job.admittedCls, groupCold: job.groupCold });
    job.state = state;
    job.result = result;
    job.error = err;
    this.finished.set(job.id, this.summary(job));
    while (this.finished.size > 200) this.finished.delete(this.finished.keys().next().value);
    if (state === 'sent') job.resolve(result); else job.reject(err);
    if (job.detached) {
      if (state === 'sent') {
        notify(this.connId, 'send.completed', { queueId: job.id, action: job.spec.action, to: job.spec.to || null, messageId: job.spec.pickId ? job.spec.pickId(result) : (result && result.key && result.key.id) || null });
      } else {
        notify(this.connId, 'send.failed', {
          queueId: job.id, action: job.spec.action, to: job.spec.to || null,
          error: errText(err), rule: (err && err.rule) || null,
        });
      }
    }
    if (state === 'failed') store.addActivity(this.connId, 'send_failed', { action: job.spec.action, queueId: job.id, rule: (err && err.rule) || null, error: errText(err) });
  }

  summary(job) {
    return {
      queueId: job.id, action: job.spec.action, state: job.state, to: job.spec.to || null,
      queuedAt: job.createdAt, finishedAt: Date.now(),
      messageId: job.state === 'sent' ? ((job.spec.pickId ? job.spec.pickId(job.result) : job.result && job.result.key && job.result.key.id) || null) : null,
      error: job.state === 'failed' ? errText(job.error) : null,
      rule: job.state === 'failed' ? ((job.error && job.error.rule) || null) : null,
    };
  }

  async execute(job) {
    job.state = 'running';
    const spec = job.spec;
    let sock = null;
    let counted = null;   // what this attempt added to the usage counters, so it can be given back
    try {
      sock = provider.getSock(this.connId);
      if (!sock) throw Object.assign(new Error('WhatsApp not connected.'), { statusCode: 503, expose: true });

      // Cold outreach: confirm the number is on WhatsApp before sending.
      if (spec.action === 'message' && job.cls === 'first' && jids.isPn(jids.bare(spec.to))) {
        let exists = this.cachedExists(spec.to);
        if (exists === undefined) {
          this.usage.numberCheck.push(Date.now());
          const res = await sock.onWhatsApp(jids.bare(spec.to));
          exists = !!(res && res[0] && res[0].exists);
          this.cacheExists(spec.to, exists);
          this.dirty = true;
        }
        if (!exists) {
          store.addActivity(this.connId, 'refused', { to: spec.to, rule: 'number_not_on_whatsapp' });
          throw new SafetyRejection({
            status: 422, rule: 'number_not_on_whatsapp',
            message: 'That number is not registered on WhatsApp, so the message was not sent. Messaging unregistered numbers is a common reason for restrictions.',
          });
        }
      }

      // Counted when the send starts.
      const now = Date.now();
      for (const { bucket, n } of this.bucketsFor(spec, job.cls, job.groupCold)) for (let i = 0; i < n; i++) this.usage[bucket].push(now);
      counted = { at: now, buckets: this.bucketsFor(spec, job.cls, job.groupCold) };
      if (spec.action === 'message' && job.cls === 'first') {
        job.coldRecord = { at: now, replied: false };
        this.fcTargets.set(jids.bare(spec.to), job.coldRecord);
        while (this.fcTargets.size > C.BOUNDS.firstContactTargets) this.fcTargets.delete(this.fcTargets.keys().next().value);
      }
      this.dirty = true;

      if (spec.typingChars > 0) await this.typing(sock, spec.to, spec.typingChars);

      // The last moment before the message is handed to WhatsApp: a person may
      // have replied from the phone while this send was waiting or "typing". The
      // send is cancelled, never retried, and no longer counts against the limits.
      const stop = this.takeoverRefusal(spec, Date.now());
      if (stop) {
        this.giveBack(counted);
        counted = null;
        throw stop;
      }

      const result = await spec.run(sock);
      // The id of every message this gateway sends is remembered, so it is never
      // mistaken for a reply typed by a person on the phone.
      const sentId = spec.pickId ? spec.pickId(result) : result && result.key && result.key.id;
      try { require('../takeover').noteOwnSent(this.connId, sentId); } catch { /* never breaks a send */ }
      // Kept in memory so a recipient's retry request can be answered (src/resend.js). Never throws.
      try { require('../resend').noteSent(this.connId, result); } catch { /* never breaks a send */ }
      // Chat history: a queued, in-memory write only. Never awaited, never throws.
      if (spec.history) { try { require('../history').noteSent(this.connId, { to: spec.to, id: sentId, history: spec.history }); } catch { /* never breaks a send */ } }
      this.finish(job, 'sent', result);
      if (!spec.noHealth) this.recordOutcome(true);
      if (spec.action === 'message') store.addActivity(this.connId, 'message_sent', { to: spec.to, queueId: job.id, class: job.cls });
    } catch (err) {
      // An attempt that never reached WhatsApp must not use up the daily limit. The
      // auto status feature skips an item from inside the send (it was deleted, the
      // window closed, the feature was switched off), and a status view that fails
      // sent nothing; both used to stay counted, which made the "views today" figure
      // climb far above the real number and block real views.
      if (counted && ((err && err.autoSkip) || spec.refundOnFail)) {
        this.giveBack(counted);
        this.dirty = true;
      }
      // A cold message that did not go out leaves no "awaiting a reply" record.
      if (job.coldRecord) { const k = jids.bare(spec.to); if (this.fcTargets.get(k) === job.coldRecord) this.fcTargets.delete(k); }
      if (!(err && err.safety) && !spec.noHealth && countsAsFailure(err)) this.recordOutcome(false);
      this.finish(job, 'failed', undefined, err);
    }
  }

  // Removes the usage entries one attempt added (see execute).
  giveBack(counted) {
    if (!counted) return;
    for (const { bucket, n } of counted.buckets) {
      for (let i = 0; i < n; i++) { const k = this.usage[bucket].lastIndexOf(counted.at); if (k !== -1) this.usage[bucket].splice(k, 1); }
    }
  }

  async typing(sock, to, chars) {
    const T = C.TYPING;
    const ms = Math.round(Math.min(T.maxMs, Math.max(T.minMs, chars * rand(T.msPerCharMin, T.msPerCharMax))));
    // Typing is part of a send, so it uses the explicit presence function.
    const send = (sock.explicit && sock.explicit.sendPresenceUpdate) || sock.sendPresenceUpdate.bind(sock);
    try { await send('composing', to); } catch { return; }
    await sleep(ms);
    try { await send('paused', to); } catch { /* the socket may have dropped */ }
  }

  // ── Retention ───────────────────────────────────────────────────────
  // Everything that records when something happened is dropped at 25 hours or
  // sooner. The known senders list is the one declared exception: the numbers
  // stay (up to 5000), but a message time older than 25 hours becomes "known".
  prune(now = Date.now()) {
    const R = C.EVENT_RETENTION_MS;
    let removed = 0;
    for (const k of Object.keys(this.usage)) { const n = this.usage[k].length; pruneOlder(this.usage[k], BUCKETS[k].windowMs, now); removed += n - this.usage[k].length; }
    let n = this.replyTs.length; pruneOlder(this.replyTs, R, now); removed += n - this.replyTs.length;
    n = this.outcomes.length; this.outcomes = this.outcomes.filter(o => now - o.t < R); removed += n - this.outcomes.length;
    n = this.disconnects.length; this.disconnects = this.disconnects.filter(t => now - t < R); removed += n - this.disconnects.length;
    for (const [j, t] of this.fcTargets) if (now - t.at >= R) { this.fcTargets.delete(j); removed++; }
    for (const [j, t] of this.groupSeen) if (now - t >= R) { this.groupSeen.delete(j); removed++; }
    for (const [j, t] of this.inbound) if (t > 1 && now - t >= R) this.inbound.set(j, 1);
    const before = this.recentFp.size; this.pruneFingerprints(now); removed += before - this.recentFp.size;
    for (const [fp, group] of this.bulk) {
      for (const [j, t] of group) if (now - t >= C.BULK_WINDOW_MS) { group.delete(j); removed++; }
      if (!group.size) this.bulk.delete(fp);
    }
    for (const [j, e] of this.exists) if (now - e.at > (e.exists ? C.EXISTS_CACHE_MS : C.EXISTS_NEGATIVE_CACHE_MS)) { this.exists.delete(j); removed++; }
    for (const [id, f] of this.finished) if (now - f.finishedAt >= R) { this.finished.delete(id); removed++; }
    if (removed) this.dirty = true;
    return removed;
  }

  // ── Persistence ─────────────────────────────────────────────────────
  serialize(now = Date.now()) {
    const U = {};
    for (const k of Object.keys(this.usage)) {
      pruneOlder(this.usage[k], BUCKETS[k].windowMs, now);
      U[k] = this.usage[k];
    }
    return {
      v: 1, savedAt: now,
      linkedAtOverride: this.linkedAtOverride,
      established: this.established,
      usage: U,
      // Who has messaged this connection is kept so they are not mistaken for
      // cold outreach, but a message time older than 25 hours is dropped: only
      // "known" (1) remains.
      inbound: Array.from(this.inbound.entries()).map(([j, t]) => [j, t > 1 && now - t >= C.EVENT_RETENTION_MS ? 1 : t]),
      fc: Array.from(this.fcTargets.entries()).filter(([, t]) => now - t.at < C.EVENT_RETENTION_MS).map(([j, t]) => [j, t.at, t.replied ? 1 : 0]),
      replyTs: this.replyTs.filter(t => now - t < C.EVENT_RETENTION_MS),
      outcomes: this.outcomes.filter(o => now - o.t < C.EVENT_RETENTION_MS).slice(-C.HEALTH.outcomeWindow),
      disconnects: this.disconnects.filter(t => now - t < C.HEALTH.disconnectWindowMs),
      pause: this.pause && this.pause.until > now ? this.pause : null,
    };
  }

  restore(s, now = Date.now()) {
    if (!s || s.v !== 1) return;
    this.linkedAtOverride = s.linkedAtOverride || null;
    this.established = !!s.established;
    for (const k of Object.keys(this.usage)) {
      const arr = Array.isArray(s.usage && s.usage[k]) ? s.usage[k].filter(t => Number.isFinite(t) && now - t < BUCKETS[k].windowMs) : [];
      this.usage[k] = arr.sort((a, b) => a - b);
    }
    // A message time older than 25 hours is never kept: only "known" (1) remains.
    for (const [j, t] of (s.inbound || [])) if (typeof j === 'string' && Number.isFinite(t)) this.inbound.set(j, t > 1 && now - t >= C.EVENT_RETENTION_MS ? 1 : t);
    for (const [j, at, r] of (s.fc || [])) if (Number.isFinite(at) && now - at < C.EVENT_RETENTION_MS) this.fcTargets.set(j, { at, replied: !!r });
    this.replyTs = (s.replyTs || []).filter(t => Number.isFinite(t) && now - t < C.EVENT_RETENTION_MS);
    this.outcomes = (s.outcomes || []).filter(o => o && Number.isFinite(o.t) && now - o.t < C.EVENT_RETENTION_MS);
    this.disconnects = (s.disconnects || []).filter(t => Number.isFinite(t) && now - t < C.EVENT_RETENTION_MS);
    if (s.pause && s.pause.until > now) this.pause = s.pause;
  }

  async load() {
    try {
      const db = require('../db/pool');
      if (!db.isReady()) return;
      const res = await db.query('SELECT state FROM gw_safety_state WHERE connection_id = $1', [this.connId]);
      if (res.rows.length) this.restore(res.rows[0].state);
      if (!this.linkedAtOverride && !this.linkedAtMs() && !this.established) { this.established = true; this.dirty = true; }
    } catch (err) {
      log.debug('Could not load the safety state; starting from memory.', { message: err && err.message });
    } finally {
      this.loaded = true;
    }
  }

  async persist() {
    if (!this.dirty || this.dropped) return;
    try {
      const db = require('../db/pool');
      if (!db.isReady()) return;
      this.dirty = false;
      this.lastPersistAt = Date.now();
      await db.query(
        `INSERT INTO gw_safety_state (connection_id, state, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (connection_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
        [this.connId, JSON.stringify(this.serialize())],
      );
    } catch (err) {
      this.dirty = true;
      log.debug('Could not save the safety state; will retry.', { message: err && err.message });
    }
  }
  persistSoon() { setImmediate(() => { this.persist().catch(() => {}); }); }
}

function errText(err) {
  if (!err) return 'Unknown error.';
  if (err.expose && err.message) return err.message;
  const code = err.output && err.output.statusCode;
  return code ? `WhatsApp could not complete the request (${code}).` : 'The request could not be completed.';
}

// Errors that say nothing about the health of the account.
function countsAsFailure(err) {
  const code = err && err.output && err.output.statusCode;
  if (code === 408 || code === 428 || code === 440 || code === 503) return false;
  if (err && err.statusCode === 503) return false;
  const msg = String((err && err.message) || '');
  if (/connection closed|not connected|timed out/i.test(msg)) return false;
  if (err && err.name === 'ValidationError') return false;
  return true;
}

function notify(connId, event, data) {
  try { require('../webhook').enqueue(connId, event, data); } catch { /* never let a webhook problem break a send */ }
}

// ── Registry and public API ───────────────────────────────────────────
function get(connId) {
  let e = engines.get(connId);
  if (!e) {
    e = new Engine(connId);
    engines.set(connId, e);
    e.ready = e.load();
    ensureTimer();
  }
  return e;
}

// Called once the connection exists and this instance holds its lease.
function attach(connId) { return get(connId).ready; }

function drop(connId) {
  const e = engines.get(connId);
  if (!e) return;
  e.dropped = true;
  for (const lane of Object.values(e.lanes)) {
    if (lane.timer) clearTimeout(lane.timer);
    for (const job of lane.jobs.slice()) {
      e.failJob(lane, job, new SafetyRejection({ status: 404, rule: 'connection_removed', message: 'The connection was removed.' }));
    }
  }
  engines.delete(connId);
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => {
    const now = Date.now();
    for (const e of engines.values()) {
      try {
        e.checkResume(now);
        e.prune(now);
        if (e.dirty && now - e.lastPersistAt >= C.PERSIST_EVERY_MS) e.persist().catch(() => {});
      } catch (err) { log.debug('Safety maintenance error', { message: err && err.message }); }
    }
  }, 30_000);
  if (timer.unref) timer.unref();
}

async function flushAll() {
  if (timer) { clearInterval(timer); timer = null; }
  await Promise.all(Array.from(engines.values()).map(e => { e.dirty = true; return e.persist(); }));
}

// Entry point for every gated action.
//   spec: { action, to?, n?, fingerprint?, typingChars?, run(sock) }
// Returns a job; use waitFor() to wait for it.
function submit(connId, spec) { return get(connId).submit(spec); }

// Same checks as submit() without queueing. Lets a route refuse early, before
// it spends time downloading a file.
function precheck(connId, spec) { get(connId).admit(spec, false); }

// Waits up to maxMs for the job. Resolves { done: true, result } when it
// finished, { done: false } when it is still queued (the caller then answers
// 202). Rejects when the job failed. A job that was not finished in time is
// marked detached so its outcome is delivered by webhook instead.
async function waitFor(job, maxMs = C.HTTP_MAX_WAIT_MS) {
  if (job.estimatedWaitMs > maxMs && job.state === 'queued') { job.detached = true; return { done: false }; }
  let t;
  const timeout = new Promise(resolve => { t = setTimeout(() => resolve('timeout'), maxMs); });
  try {
    const r = await Promise.race([job.promise, timeout]);
    if (r === 'timeout') {
      if (job.state === 'sent' || job.state === 'failed') return job.state === 'sent' ? { done: true, result: job.result } : Promise.reject(job.error);
      job.detached = true;
      return { done: false };
    }
    return { done: true, result: r };
  } finally {
    clearTimeout(t);
  }
}

function queuedInfo(job) {
  const reason = job.waitReason in REASONS ? job.waitReason : 'queue_position';
  return {
    queueId: job.id,
    rule: reason,
    reason: REASONS[reason],
    estimatedWaitSeconds: Math.max(1, Math.round(job.estimatedWaitMs / 1000)),
  };
}

function getJob(connId, queueId) {
  const e = engines.get(connId);
  if (!e) return null;
  for (const lane of Object.values(e.lanes)) {
    const j = lane.jobs.find(x => x.id === queueId);
    if (j) return { queueId: j.id, action: j.spec.action, state: 'queued', to: j.spec.to || null, queuedAt: j.createdAt, rule: j.waitReason, reason: REASONS[j.waitReason] || null, estimatedStartAt: j.readyAt };
    if (lane.running) { /* running job is tracked in finished once done */ }
  }
  return e.finished.get(queueId) || null;
}

// Pause check for actions that are not individually limited.
function guard(connId) { get(connId).assertActive(); }

// Human takeover: fails the queued sends for a chat that has just been paused.
function cancelQueued(connId, forms) { const e = engines.get(connId); return e ? e.cancelQueuedFor(forms) : 0; }

function noteInbound(connId, forms, ts) { get(connId).noteInbound(forms, ts); }
function noteKnown(connId, jid, ts) { get(connId).noteKnown(jid, ts); }
function noteGroupSeen(connId, forms, ts) { get(connId).noteGroupSeen(forms, ts); }
// How the engine sees a number right now (for the classify route).
function explain(connId, jid) {
  const e = get(connId); const now = Date.now(); const j = jids.bare(jid);
  const cls = e.classify(j, now);
  const ts = e.knownTs(j);
  const w = e.awaitingReply(j, now);
  const reason = cls === 'group' ? 'This is a group.'
    : cls === 'reply' ? 'This number messaged this connection in the last 24 hours.'
    : cls === 'known' ? (ts !== undefined ? 'This number messaged this connection earlier or has a chat on the phone.' : 'This number is a saved contact on the phone.')
    : 'Not a saved contact, no chat on the phone and it has not messaged this connection (or this has not synced yet).';
  return { jid: j, outreach: cls === 'first' ? 'cold_outreach' : cls, reason, savedContact: e.isSavedContact(j), seenOnlyInGroups: cls === 'first' && e.isGroupSeen(j, now), awaitingReply: !!w };
}
function noteDisconnect(connId, code) { get(connId).noteDisconnect(code); }
function noteConnected(connId) { store.addActivity(connId, 'connected', {}); }
function onFreshLink(connId, at) { get(connId).onFreshLink(at); }
function isConnectBlocked(connId) { const e = engines.get(connId); return !!(e && e.isConnectBlocked()); }
// Senders this connection has seen, newest first.
function knownJids(connId, max) {
  const e = engines.get(connId);
  if (!e) return [];
  return Array.from(e.inbound.keys()).reverse().slice(0, max || C.BOUNDS.statusAudience);
}
function cachedExists(connId, jid) { return get(connId).cachedExists(jid); }
// Hourly sweep (src/retention.js): returns how many entries were removed.
function pruneAll(now = Date.now()) {
  let n = 0;
  for (const e of engines.values()) { try { n += e.prune(now); } catch (err) { log.debug('Safety prune error', { message: err && err.message }); } }
  return n;
}
function cacheExists(connId, jid, exists) { get(connId).cacheExists(jid, exists); }

// What the auto status feature needs to know: is this connection paused or
// slowed down by the engine, and how old is it.
function autoState(connId) {
  const e = engines.get(connId);
  if (!e) return { paused: false, pausedUntil: null, slow: false };
  const now = Date.now();
  e.checkResume(now);
  const paused = !!(e.pause && e.pause.until > now);
  const h = e.health(now);
  return { paused, pausedUntil: paused ? e.pause.until : null, slow: !paused && h.slowFactor > 1 };
}

// What GET /safety returns.
function describe(connId) {
  const e = get(connId);
  const now = Date.now();
  e.checkResume(now);
  const a = e.age(now);
  const lim = e.limits(now);
  const h = e.health(now);
  const used = (b) => { pruneOlder(e.usage[b], BUCKETS[b].windowMs, now); return countWithin(e.usage[b], BUCKETS[b].windowMs, now); };
  const row = (bucket, limit) => ({ used: used(bucket), queued: e.pendingCount(bucket), limit, remaining: Math.max(0, limit - used(bucket) - e.pendingCount(bucket)) });
  const minute = countWithin(e.usage.messages, 60_000, now);
  const hour = countWithin(e.usage.messages, C.HOUR, now);

  let nextRise = null;
  if (a.linkedAt && !a.established) {
    const idx = C.WARMUP_SCHEDULE.indexOf(a.stage);
    const next = C.WARMUP_SCHEDULE[idx + 1];
    if (next) {
      nextRise = {
        at: new Date(a.linkedAt + (next.fromDay - 1) * C.DAY).toISOString(),
        limits: { messagesPerDay: next.messagesPerDay, firstContactPerDay: next.firstContactPerDay, coldOutreachPerDay: next.firstContactPerDay },
      };
    }
  }
  const stageLabel = a.stage.toDay === null ? `after day ${a.stage.fromDay - 1} (ceiling)` : `days ${a.stage.fromDay} to ${a.stage.toDay}`;
  return {
    warmup: {
      linkedAt: a.linkedAt ? new Date(a.linkedAt).toISOString() : null,
      ageDays: a.ageDays,
      stage: stageLabel,
      atCeiling: a.stage.toDay === null,
      establishedWithoutTimestamp: a.established,
      nextRise,
    },
    limits: lim,
    usage: {
      messagesPerDay:          row('messages', lim.messagesPerDay),
      messagesPerHour:         { used: hour, limit: lim.messagesPerHour, remaining: Math.max(0, lim.messagesPerHour - hour) },
      messagesPerMinute:       { used: minute, limit: lim.messagesPerMinute, remaining: Math.max(0, lim.messagesPerMinute - minute) },
      firstContactPerDay:      row('firstContact', lim.firstContactPerDay),
      coldOutreachPerDay:      row('firstContact', lim.firstContactPerDay),
      groupColdOutreachPerDay: row('groupCold', lim.groupColdOutreachPerDay),
      numberChecksPerHour:     row('numberCheck', lim.numberChecksPerHour),
      lookupsPerDay:           row('lookup', lim.lookupsPerDay),
      reactionsPerDay:         row('reaction', lim.reactionsPerDay),
      statusPostsPerDay:       row('statusPost', lim.statusPostsPerDay),
      statusViewsPerDay:       row('statusView', lim.statusViewsPerDay),
      statusInteractionsPerDay: row('statusInteract', lim.statusInteractionsPerDay),
      groupsCreatedPerDay:     row('groupCreate', lim.groupsCreatedPerDay),
      participantsAddedPerDay: row('groupAdd', lim.participantsAddedPerDay),
      participantsRemovedPerDay: row('groupRemove', lim.participantsRemovedPerDay),
      selfRepliesPerDay:       row('selfReply', lim.selfRepliesPerDay),
    },
    queue: { length: e.queuedTotal(), max: lim.queueLength },
    health: {
      rating: h.rating,
      summary: e.healthSentence(h, now),
      slowdownFactor: h.slowFactor,
      signals: h.signals,
      pausedUntil: e.pause && e.pause.until > now ? new Date(e.pause.until).toISOString() : null,
      pauseReason: e.pause && e.pause.until > now ? e.pause.reason : null,
    },
  };
}

// What GET /safety/limits returns: the real constants.
function describeConstants() {
  return {
    warmupSchedule: C.WARMUP_SCHEDULE.map(s => ({ ...s, coldOutreachPerDay: s.firstContactPerDay })),
    ceilings: { ...C.CEILINGS, coldOutreachPerDay: C.CEILINGS.firstContactPerDay, messagesPerHour: Math.round(C.CEILINGS.messagesPerDay * C.CEILINGS.messagesPerHourFraction) },
    earlierAgesScale: `Every limit other than messagesPerDay and firstContactPerDay is scaled by (messagesPerDay / ${C.CEILINGS.messagesPerDay}) before day 22, and never goes below ${C.FLOOR_FRACTION * 100} percent of its ceiling.`,
    pacingMilliseconds: {
      reply: C.GAPS.reply, knownContact: C.GAPS.known, firstContact: C.GAPS.firstContact, coldOutreach: C.GAPS.firstContact,
      light: C.GAPS.light, group: C.GAPS.group, statusPost: C.GAPS.statusPost, lookup: C.GAPS.lookup,
    },
    typing: { ...C.TYPING },
    replyWindowHours: C.REPLY_WINDOW_MS / C.HOUR,
    duplicateWindowSeconds: C.DUPLICATE_WINDOW_MS / 1000,
    bulkRule: { distinctNewRecipients: C.BULK_MAX_RECIPIENTS, windowMinutes: C.BULK_WINDOW_MS / 60000 },
    coldOutreach: {
      definition: 'A message that starts a conversation with a number that is not a saved contact, has no chat on the phone and has not messaged this connection. Answering a person who wrote first is never cold outreach.',
      noSecondMessageUntilReply: true, rule: 'awaiting_reply', recordKeptHours: C.EVENT_RETENTION_MS / C.HOUR,
      groupOnlyCap: 'Half of the daily cold outreach cap, rounded up, never below 2, counted inside the normal cap.',
    },
    webhookRetryWindowMinutesMax: C.WEBHOOK.retryCeilingMs / 60000,
    idempotencyKeyMinutes: C.RETENTION.idempotencyMs / 60000,
    autoStatus: {
      likeChanceMax: C.AUTO_STATUS.likeChanceMax,
      shortestViewDelayMinutes: C.AUTO_STATUS.minDelayMs / 60_000,
      viewGapSeconds: C.AUTO_STATUS.viewGapMs.map(x => x / 1000),
      viewsPerHour: C.AUTO_STATUS.viewsPerHour,
      viewsPerDay: C.AUTO_STATUS.viewsPerDay,
      likesPerDay: C.AUTO_STATUS.likesPerDay,
      likeDelaySeconds: C.AUTO_STATUS.likeDelayMs.map(x => x / 1000),
    },
    takeover: {
      pauseMinutesDefault: C.TAKEOVER.pauseDefaultMin, pauseMinutesMin: C.TAKEOVER.pauseMinMin, pauseMinutesMax: C.TAKEOVER.pauseMaxMin,
      humanOnlyMax: C.TAKEOVER.humanOnlyMax, rules: ['chat_paused', 'human_only'],
    },
    requestWaitSeconds: C.HTTP_MAX_WAIT_MS / 1000,
    queueItemTtlMinutes: C.QUEUE_ITEM_TTL_MS / 60000,
    numberExistsCacheDays: C.EXISTS_CACHE_MS / C.DAY,
    numberExistsCacheHours: C.EXISTS_CACHE_MS / C.HOUR,
    health: { ...C.HEALTH },
    reconnect: { ...C.RECONNECT },
    note: 'These are hard ceilings in code. They cannot be raised by an environment variable or from the dashboard. A connection can only lower them with its limitScale setting (0.1 to 1).',
  };
}

module.exports = {
  SafetyRejection, configure, attach, drop, submit, precheck, waitFor, queuedInfo, getJob,
  guard, noteInbound, noteKnown, noteGroupSeen, explain, noteDisconnect, noteConnected, onFreshLink, isConnectBlocked,
  knownJids, cachedExists, cacheExists, pruneAll, describe, describeConstants, flushAll, autoState, cancelQueued,
  // exposed for tests
  _internals: { Engine, get, computeLimits, stageFor, ACTIONS, BUCKETS, fitsAt, countWithin, engines },
};
