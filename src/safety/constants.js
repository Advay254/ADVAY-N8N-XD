'use strict';

// Ban protection constants. EVERY number the safety engine uses lives in this
// file, so the limits can be read, reviewed and documented in one place.
//
// These are HARD ceilings in code. They cannot be raised through an
// environment variable or the dashboard. A connection may only LOWER its
// limits (the per-connection "limitScale" setting, 0.1 to 1).
//
// The values are tuned for automation: replying to people who message the
// number is low risk and allowed in volume. The limits only bite on the
// patterns that actually get numbers restricted: sudden volume from a new
// number, mass cold messaging, bursts, the same text to many strangers, and
// bulk lookups or group actions.

const HOUR = 3_600_000;
const DAY  = 24 * HOUR;

// ── Retention ─────────────────────────────────────────────────────────
// No WhatsApp event (a status, an activity entry, a cached message, a schedule
// or action record) is kept longer than this, in memory or in the database.
// Statuses expire after 24 hours; one hour is added to be sure.
const EVENT_RETENTION_MS = 25 * HOUR;
// Downloaded inbound media is deleted this long after it was received, and its
// link stops working at the same moment.
const MEDIA_KEEP_MS = 7 * 60_000;

// The hourly sweep (src/retention.js) enforces every declared maximum age.
// Idempotency keys (duplicate send protection) are remembered for exactly this
// long, in memory only.
const RETENTION = Object.freeze({
  sweepEveryMs:   HOUR,
  idempotencyMs:  3 * 60_000,
});

// ── Warm-up by connection age ─────────────────────────────────────────
// Age is measured from the moment the connection was first linked. Day 1 is
// the first 24 hours. After day 21 the ceiling applies for good.
const WARMUP_SCHEDULE = Object.freeze([
  Object.freeze({ fromDay: 1,  toDay: 3,    messagesPerDay: 200,  firstContactPerDay: 10  }),
  Object.freeze({ fromDay: 4,  toDay: 7,    messagesPerDay: 400,  firstContactPerDay: 20  }),
  Object.freeze({ fromDay: 8,  toDay: 14,   messagesPerDay: 700,  firstContactPerDay: 40  }),
  Object.freeze({ fromDay: 15, toDay: 21,   messagesPerDay: 1000, firstContactPerDay: 60  }),
  Object.freeze({ fromDay: 22, toDay: null, messagesPerDay: 1500, firstContactPerDay: 100 }), // ceiling
]);

// ── Ceilings (reached after day 21) ───────────────────────────────────
// Earlier ages scale every limit below by (messagesPerDay / 1500), but never
// below FLOOR_FRACTION of the ceiling value.
const CEILINGS = Object.freeze({
  messagesPerDay:          1500,
  firstContactPerDay:      100,
  messagesPerMinute:       12,
  messagesPerHourFraction: 1 / 8,   // per hour = about one eighth of the daily limit
  numberChecksPerHour:     60,
  lookupsPerDay:           100,     // profile picture, about, group list, group info
  reactionsPerDay:         400,     // polls count as messages, not reactions
  statusPostsPerDay:       10,
  statusViewsPerDay:       500,
  statusInteractionsPerDay: 150,    // status likes, reactions and replies together
  groupsCreatedPerDay:     3,
  participantsAddedPerDay: 60,
  participantsRemovedPerDay: 60,
  queueLength:             200,     // waiting items per connection
});
const FLOOR_FRACTION = 0.5;

// ── Human-like timing (milliseconds) ──────────────────────────────────
const GAPS = Object.freeze({
  reply:        Object.freeze([1_500, 5_000]),    // recipient messaged in the last 24 hours
  known:        Object.freeze([3_000, 10_000]),   // they messaged before, but not in the last 24 hours
  firstContact: Object.freeze([8_000, 25_000]),   // never messaged this connection
  light:        Object.freeze([1_000, 3_000]),    // reactions, status views and interactions
  group:        Object.freeze([3_000, 8_000]),    // group creation and participant changes
  statusPost:   Object.freeze([3_000, 8_000]),
  lookup:       Object.freeze([400, 1_200]),      // existence checks and profile lookups
});
const TYPING = Object.freeze({
  msPerCharMin: 28,
  msPerCharMax: 62,
  minMs: 900,
  maxMs: 9_000,
});
const REPLY_WINDOW_MS = DAY;          // "messaged recently"

// ── Duplicate and bulk rules ──────────────────────────────────────────
const DUPLICATE_WINDOW_MS     = 60_000;   // exact same message to the same recipient
const BULK_WINDOW_MS          = HOUR;     // same body to many cold outreach recipients
const BULK_MAX_RECIPIENTS     = 5;        // more than this within the window is stopped

// ── Waiting and queueing ──────────────────────────────────────────────
const HTTP_MAX_WAIT_MS   = 25_000;        // how long a send request waits before answering 202
const QUEUE_ITEM_TTL_MS  = 30 * 60_000;   // a queued item older than this is failed
const NOT_CONNECTED_RETRY_MS = 5_000;
const EXISTS_CACHE_MS    = EVENT_RETENTION_MS;   // registered numbers are cached for 25 hours at most
const EXISTS_NEGATIVE_CACHE_MS = 6 * HOUR;       // numbers that were not registered are re-checked sooner
const EXISTS_CACHE_MAX   = 5_000;
const GROUPS_CACHE_MS    = 5 * 60_000;

// ── Health signals ────────────────────────────────────────────────────
const HEALTH = Object.freeze({
  outcomeWindow:        50,         // last N sends are examined
  outcomeMaxAgeMs:      2 * HOUR,   // older outcomes are ignored
  minSamples:           20,         // failure rate needs at least this many sends
  failureRateCaution:   0.15,       // slow down above this
  failureRatePause:     0.40,       // protected pause above this
  consecutiveCaution:   5,          // repeated rejected sends in a row: slow down
  consecutivePause:     10,         // ... and pause
  disconnectWindowMs:   10 * 60_000,
  disconnectsCaution:   3,
  disconnectsPause:     6,
  replyRatioMinFirstContacts: 20,   // only judged once this many cold outreach messages were made today
  replyRatioCaution:    0.03,       // replies per cold outreach message
  slowFactorCaution:    2,          // delays are multiplied by this under caution
  slowFactorMax:        4,
  pauseHoursFailures:   3,
  pauseHoursDisconnects: 3,
  pauseHoursForbidden:  24,
});

// ── Webhook delivery (v1.5.0) ─────────────────────────────────────────
// A failed delivery is kept for at most the retry window, then deleted and
// never delivered later. The window is a per-connection setting
// (webhookRetryMinutes) that can never exceed this ceiling.
const WEBHOOK = Object.freeze({
  retryCeilingMs:   5 * 60_000,
  retryDelaysMs:    Object.freeze([5_000, 20_000, 60_000, 120_000]),   // then every 2 minutes
  replayGapMs:      Object.freeze([1_000, 3_000]),                      // between delayed events once the receiver is back
  firstTryGraceMs:  10_000,       // with retries off, how long an event may wait for a free slot
  logMax:           50,
});

// ── Message batching (v1.5.1) ─────────────────────────────────────────
// Optional, per connection, off by default. Incoming text messages from one
// person in a direct chat are held briefly and delivered to the webhook as one
// combined message. Nothing here can be raised by a setting: a connection's own
// quiet time and maximum hold only move inside these limits. Batches live in
// memory only and never wait longer than maxHoldMaxMs.
const BATCHING = Object.freeze({
  quietDefaultMs:   4_000,
  quietMinMs:       2_000,
  quietMaxMs:       15_000,    // ceiling of the quiet time setting
  holdDefaultMs:    12_000,
  holdMinMs:        5_000,
  holdMaxMs:        30_000,    // ceiling of the maximum hold setting
  maxMessages:      20,        // a batch is delivered at once at this many messages
  maxChars:         8_000,     // ... or at this many characters of text
  finishedFactor:   0.6,       // wait about this share of the quiet time after a finished sentence
  finishedMinMs:    2_000,     // ... but never less than this
  unfinishedFactor: 1.5,       // wait this many times the quiet time after an unfinished one
});

// ── Human takeover (v1.5.2) ───────────────────────────────────────────
// Optional, per connection, off by default. When the owner replies to a person
// from the phone (or another linked device), that chat belongs to the human for
// a while. A connection's own pause length can only move inside these limits;
// the 24 hour ceiling cannot be raised by a setting.
const TAKEOVER = Object.freeze({
  pauseDefaultMin:  120,           // pause after the last human reply
  pauseMinMin:      5,
  pauseMaxMin:      24 * 60,       // ceiling: 24 hours
  humanOnlyMax:     200,           // numbers on the human-only list
  replyMaxAgeMs:    2 * 60_000,    // a message older than this never starts a pause (history sync, offline catch-up)
  appendGraceMs:    2_000,         // an outgoing "append" message waits this long so the echo of our own send is recognised first
  ownIdsMax:        5_000,         // ids of messages this gateway sent itself, per connection (kept 25 hours at most)
  maxPausesPerConn: 2_000,         // pauses held in memory per connection
});

// ── Chat history (v1.5.3) ─────────────────────────────────────────────
// A short rolling record of the recent messages of each personal chat, kept in
// the gateway's own database (text encrypted), read through GET /history. No
// setting can raise these.
const HISTORY = Object.freeze({
  maxPerChat:    12,               // newest messages kept per chat
  maxAgeMs:      25 * HOUR,        // nothing older is stored, and nothing is kept longer
  maxTextChars:  2_000,            // text per message is cut here
  queueMax:      2_000,            // writes waiting in memory; the oldest are dropped beyond this
  flushBatch:    50,               // writes sent to the database at once
  flushEveryMs:  1_000,            // how often waiting writes are flushed
  ownerGraceMs:  2_000,            // an outgoing message waits this long so the echo of a gateway send is recognised first
});

// ── Self-chat commands (v1.5.4) ───────────────────────────────────────
// The owner controls the gateway by writing a command in the chat with their own
// number. These limits cannot be raised by a setting.
const SELFCMD = Object.freeze({
  markerDefault:   '!!',
  markerMin:       2,                // a single character is never allowed
  markerMax:       12,
  commandsPerHour: 30,               // more are ignored silently
  repliesPerDay:   60,               // replies the gateway sends to the own chat per day (they also count as messages)
  maxAgeMs:        2 * 60_000,       // a command older than this is ignored (history sync, offline catch-up)
  listValidMs:     10 * 60_000,      // list numbers from the last paused or humanonly reply
  graceMs:         1_000,            // a command waits this long so the echo of a gateway send is recognised first
  seenMax:         2_000,            // message ids already handled, per connection (kept 25 hours at most)
});

// ── Reconnecting ──────────────────────────────────────────────────────
const RECONNECT = Object.freeze({
  baseMs:     5_000,
  maxMs:      300_000,
  jitter:     0.3,                  // +/- 30 percent
  bootGapMs:  Object.freeze([20_000, 60_000]),  // stagger between connections after a boot
});

// ── In-memory bounds ──────────────────────────────────────────────────
const BOUNDS = Object.freeze({
  inboundJids:      5_000,   // remembered senders per connection (persisted)
  firstContactTargets: 2_000,
  statuses:         200,
  activity:         300,
  statusAudience:   1_000,   // contacts a status post is addressed to
  groupSeen:        5_000,   // numbers remembered as seen only through a group (memory, 25 hours)
});

const PERSIST_EVERY_MS = 60_000;

// ── Automatic status viewing and liking (v1.2.1) ──────────────────────
// Hard ceilings and fixed timings of the auto status feature. None of these
// can be raised from the dashboard or an environment variable; a connection's
// own settings can only move inside them. The safety engine's own status view
// and status interaction limits still apply on top of these.
const AUTO_STATUS = Object.freeze({
  likeChanceMax:        40,            // percent, ceiling of the like chance setting
  likeChanceDefault:    20,
  minDelayMs:           10 * 60_000,   // never view a status earlier than this after it was posted
  maxDelayDefaultMin:   120,           // longest delay before viewing (minutes), default
  maxDelayMinMin:       15,            // the longest-delay setting cannot go below this
  maxDelayMaxMin:       360,           // ... or above this (6 hours)
  viewGapMs:            Object.freeze([30_000, 180_000]),   // random gap between two automatic views
  viewsPerHour:         40,
  viewsPerDay:          300,
  likesPerDay:          30,
  likeDelayMs:          Object.freeze([20_000, 120_000]),   // like follows the view after this long
  likeWindowMs:         20 * 60_000,   // a like not sent this long after the view is dropped
  likePerPersonMs:      DAY,           // at most one automatic like per person in this window
  maxAgeMs:             23 * HOUR,     // statuses older than this are never viewed (they expire at 24 hours)
  activeStartDefault:   7,
  activeEndDefault:     23,
  minWindowHours:       2,
  windowSlackMs:        45 * 60_000,   // at most this long after the window opens (a random time within)
  backlogSpreadMs:      Object.freeze([60_000, 20 * 60_000]),   // overdue statuses (offline, restart) are spread over this
  overdueGraceMs:       120_000,       // later than this past its time a status counts as overdue
  retryDelaysMs:        Object.freeze([60_000, 5 * 60_000, 20 * 60_000]),  // failed view: growing delays, then failed
  likeRetryDelaysMs:    Object.freeze([30_000, 2 * 60_000, 8 * 60_000]),
  keepMs:               EVENT_RETENTION_MS,   // schedule and action records are kept this long, then deleted
  ignoreMax:            500,
  recentMax:            200,
  receiptsCheckMs:      30 * 60_000,   // how often the read receipts setting is re-read
  receiptsOffCheckMs:   5 * 60_000,    // ... while it is off
  maxWakeMs:            30_000,        // the scheduler re-checks at least this often
});

module.exports = Object.freeze({
  HOUR, DAY,
  WARMUP_SCHEDULE, CEILINGS, FLOOR_FRACTION,
  GAPS, TYPING, REPLY_WINDOW_MS,
  DUPLICATE_WINDOW_MS, BULK_WINDOW_MS, BULK_MAX_RECIPIENTS,
  HTTP_MAX_WAIT_MS, QUEUE_ITEM_TTL_MS, NOT_CONNECTED_RETRY_MS,
  EXISTS_CACHE_MS, EXISTS_NEGATIVE_CACHE_MS, EXISTS_CACHE_MAX, GROUPS_CACHE_MS,
  HEALTH, RECONNECT, WEBHOOK, RETENTION, BOUNDS, PERSIST_EVERY_MS, AUTO_STATUS, BATCHING, TAKEOVER, HISTORY, SELFCMD, EVENT_RETENTION_MS, MEDIA_KEEP_MS,
});
