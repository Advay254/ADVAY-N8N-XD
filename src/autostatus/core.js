'use strict';

// Scheduling core of the automatic status viewing and liking feature, for ONE
// connection. It knows nothing about sockets, the database or HTTP: everything
// outside comes in through `env` (settings, connection state, sending) and
// `store` (saving items), and time and randomness are injectable, so the whole
// behaviour can be tested with a controllable clock.
//
// What it guarantees:
//   - A status is never viewed earlier than 10 minutes after it was posted, and
//     the delay is a different random value for every status.
//   - Views happen strictly one at a time, each in its own call, with a random
//     30 to 180 second gap between any two; at most 40 per hour and 300 a day.
//   - Statuses of one person are viewed in posted order; across people the
//     order is random.
//   - A deleted status is never viewed: its pending view and like are cancelled
//     the moment the deletion arrives, and it is checked again right before the
//     view is sent.
//   - Nothing is viewed or liked outside the active hours.
//   - A like only follows a successful automatic view, is rolled once per
//     viewed status, and is limited to one per person per 24 hours.
//   - Overdue items (after downtime, a pause, a reconnect or a restart) are
//     given new random times in a spread, never sent in a burst.
//   - Nothing is kept longer than 25 hours: status records and the small list
//     of past actions (used for the hourly and daily caps and the one like per
//     person per 24 hours rule) are both dropped after 25 hours.

const { AUTO_STATUS: A, HOUR, DAY } = require('../safety/constants');
const T = require('./time');

const NOT_REAL = new Set(['protocol', 'unknown', 'reaction', 'poll_vote', 'button_reply', 'list_reply']);
const STATUS_JID = 'status@broadcast';

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
  clearTimeout: (t) => clearTimeout(t),
};

function skipError(reason) {
  // Thrown from inside the send function when the status must not be viewed or
  // liked after all. It is not an account problem, so it has no health effect.
  return Object.assign(new Error(reason), { name: 'ValidationError', autoSkip: reason });
}

class Runner {
  constructor(opts) {
    this.connId = opts.connId;
    this.clock = opts.clock || realClock;
    this.rand = opts.rand || Math.random;
    this.env = opts.env;
    this.store = opts.store || { save() {}, purge() {} };
    this.emit = opts.emit || (() => {});
    this.activity = opts.activity || (() => {});
    this.log = opts.log || { warn() {}, debug() {} };
    this.items = new Map();          // status id -> item
    this.deleted = new Map();        // status id -> time the deletion arrived (for statuses not seen yet)
    this.actions = [];               // { kind: 'view' | 'like', key, at } of the last 25 hours, oldest first
    this.viewNotBefore = 0;          // no automatic view before this moment (gap, retry cooldown)
    this.busy = false;
    this.timer = null;
    this.stopped = false;
    this.wasBlocked = true;          // the first time the gate opens, overdue items are spread
    this.lastPurgeAt = 0;
    this.lastFp = null;              // fingerprint of the settings last acted on
  }

  // ── Small helpers ───────────────────────────────────────────────────
  now() { return this.clock.now(); }
  between(range) { return Math.round(range[0] + this.rand() * (range[1] - range[0])); }
  settings() { return this.env.settings(); }
  posterKey(item) { return item.posterPhone || item.poster; }

  pendingItems() { return Array.from(this.items.values()).filter(i => i.state === 'pending'); }

  isIgnored(item, s) {
    if (!s.ignore.length) return false;
    const phones = [item.posterPhone];
    if (this.env.phoneForJid) phones.push(this.env.phoneForJid(item.poster));
    return phones.some(p => p && s.ignore.includes(String(p)));
  }

  isDeleted(item) { return item.state === 'cancelled' || this.deleted.has(item.id); }

  // ── Persistence of one item ─────────────────────────────────────────
  touch(item, now) { item.updatedAt = now === undefined ? this.now() : now; this.store.save(item); }

  finishItem(item, state, reason) {
    item.state = state;
    item.reason = reason || null;
    this.touch(item);
    if (state === 'skipped' || state === 'cancelled' || state === 'failed') {
      this.activity(`auto_status_${state}`, { statusId: item.id, poster: item.posterPhone || item.poster, reason: item.reason });
    }
  }

  // ── Loading (boot) ──────────────────────────────────────────────────
  // Items come from the database. Pending ones carry on; the ones that are
  // overdue are spread out again so a restart never causes a burst. After a
  // restart nothing is sent before a random 30 to 180 seconds.
  load(rows, actions) {
    const now = this.now();
    for (const r of rows || []) {
      if (!r || !r.id) continue;
      this.items.set(r.id, { ...r });
    }
    this.actions = (actions || []).filter(a => a && a.at > now - A.keepMs).map(a => ({ kind: a.kind, key: a.key, at: a.at })).sort((x, y) => x.at - y.at);
    this.viewNotBefore = now + this.between(A.viewGapMs);
    this.respread(now);
  }

  start() { this.stopped = false; this.schedule(); }

  stop() {
    this.stopped = true;
    if (this.timer) { this.clock.clearTimeout(this.timer); this.timer = null; }
  }

  // ── Intake ──────────────────────────────────────────────────────────
  // info: { id, poster, posterPhone, postedAt (ms), type, fromMe }
  onStatus(info) {
    if (this.stopped) return { accepted: false, why: 'stopped' };
    const now = this.now();
    const s = this.settings();
    if (!s.autoView) return { accepted: false, why: 'off' };
    if (!info || !info.id || !info.poster) return { accepted: false, why: 'invalid' };
    if (info.fromMe) return { accepted: false, why: 'own' };
    const own = this.env.ownPhone && this.env.ownPhone();
    if (own && info.posterPhone && String(info.posterPhone) === String(own)) return { accepted: false, why: 'own' };
    if (NOT_REAL.has(info.type)) return { accepted: false, why: 'not_a_post' };
    if (this.items.has(info.id)) return { accepted: false, why: 'known' };
    if (this.deleted.has(info.id)) return { accepted: false, why: 'deleted' };

    const postedAt = Math.min(Number(info.postedAt) || now, now);
    const item = {
      id: info.id, poster: info.poster, posterPhone: info.posterPhone || null,
      postedAt, dueAt: postedAt + A.minDelayMs, state: 'pending', reason: null,
      likeDecision: null, likeDueAt: null, viewedAt: null, likedAt: null,
      attempts: 0, likeAttempts: 0, createdAt: now, updatedAt: now,
    };
    this.items.set(item.id, item);

    if (this.isIgnored(item, s)) { this.finishItem(item, 'skipped', 'on the ignore list'); return { accepted: false, why: 'ignored' }; }
    if (now - postedAt > A.maxAgeMs) { this.finishItem(item, 'skipped', 'older than 23 hours'); return { accepted: false, why: 'too_old' }; }

    // A different random time for every status, 10 minutes to the longest delay after posting.
    const maxMs = s.maxDelayMinutes * 60_000;
    let due = postedAt + A.minDelayMs + Math.round(this.rand() * (maxMs - A.minDelayMs));
    // Arrived late (offline, reconnect): never in the past, spread over a random span instead.
    if (due < now) due = Math.max(now, postedAt + A.minDelayMs) + this.between(A.backlogSpreadMs);
    due = this.placeInWindow(due, s);
    if (due > postedAt + A.maxAgeMs) { this.finishItem(item, 'skipped', 'the next active hours start after the status would expire'); return { accepted: false, why: 'expires' }; }
    item.dueAt = due;
    this.touch(item, now);
    this.schedule();
    return { accepted: true, dueAt: due };
  }

  // A deletion cancels the pending view and any pending like at once.
  onDeleted(id) {
    if (!id) return;
    const now = this.now();
    const item = this.items.get(id);
    if (!item) {
      this.deleted.set(id, now);
      if (this.deleted.size > 2000) this.deleted.delete(this.deleted.keys().next().value);
      return;
    }
    this.deleted.set(id, now);
    if (item.state === 'pending') this.finishItem(item, 'cancelled', 'deleted by the poster');
    else if (item.state === 'viewed' && item.likeDecision === true && !item.likedAt) {
      item.likeDecision = false;
      item.reason = 'deleted before the like';
      this.touch(item, now);
    }
    this.schedule();
  }

  // The person saved new settings.
  onSettingsChanged() {
    const s = this.settings();
    const now = this.now();
    this.lastFp = JSON.stringify(s);
    for (const item of this.items.values()) {
      if (item.state === 'pending') {
        if (!s.autoView) this.finishItem(item, 'cancelled', 'automatic viewing was switched off');
        else if (this.isIgnored(item, s)) this.finishItem(item, 'skipped', 'on the ignore list');
        else if (!T.inWindow(item.dueAt, s.timezone, s.activeStartHour, s.activeEndHour)) {
          item.dueAt = this.placeInWindow(item.dueAt, s);
          this.touch(item, now);
        }
      } else if (item.state === 'viewed' && item.likeDecision === true && !item.likedAt) {
        if (!s.autoView || !s.autoLike) { item.likeDecision = false; item.reason = 'automatic liking was switched off'; this.touch(item, now); }
        else if (this.isIgnored(item, s)) { item.likeDecision = false; item.reason = 'on the ignore list'; this.touch(item, now); }
      }
    }
    this.schedule();
  }

  // ── Active hours ────────────────────────────────────────────────────
  // A time outside the active hours moves to a random time shortly after the
  // next window starts.
  placeInWindow(t, s) {
    if (T.inWindow(t, s.timezone, s.activeStartHour, s.activeEndHour)) return t;
    const open = T.nextWindowStart(t, s.timezone, s.activeStartHour, s.activeEndHour);
    const slack = Math.min(A.windowSlackMs, (T.windowHours(s.activeStartHour, s.activeEndHour) * HOUR) / 4);
    return open + Math.round(this.rand() * slack);
  }

  // ── Spreading ───────────────────────────────────────────────────────
  // Overdue pending items get new, increasing random times (each 30 to 180
  // seconds after the previous), same-person items staying in posted order.
  respread(now) {
    const s = this.settings();
    const overdue = this.pendingItems().filter(i => i.dueAt < now - A.overdueGraceMs);
    if (!overdue.length) return 0;
    const byPoster = new Map();
    for (const i of overdue.sort((a, b) => a.postedAt - b.postedAt || (a.id < b.id ? -1 : 1))) {
      const k = this.posterKey(i);
      if (!byPoster.has(k)) byPoster.set(k, []);
      byPoster.get(k).push(i);
    }
    const queues = Array.from(byPoster.values());
    let cursor = Math.max(now, this.viewNotBefore);
    while (queues.length) {
      const qi = Math.floor(this.rand() * queues.length);
      const item = queues[qi].shift();
      if (!queues[qi].length) queues.splice(qi, 1);
      cursor += this.between(A.viewGapMs);
      let due = Math.max(cursor, item.postedAt + A.minDelayMs);
      due = this.placeInWindow(due, s);
      item.dueAt = due;
      if (due > cursor) cursor = due;
      this.touch(item, now);
    }
    return overdue.length;
  }

  // ── Gate: may anything be sent now, and if not, why ─────────────────
  gate(now) {
    const s = this.settings();
    if (!s.autoView) return { ok: false, code: 'off', text: 'Automatic status viewing is switched off for this connection.' };
    if (this.env.readReceipts() === 'none') {
      return { ok: false, code: 'read_receipts_off', text: 'Read receipts are off on this WhatsApp account, so views and likes would not be visible to the other person. Turn read receipts on in WhatsApp privacy settings (this also turns on blue ticks in chats).' };
    }
    const eng = this.env.engine();
    if (eng.paused) {
      return { ok: false, code: 'paused', until: eng.pausedUntil || undefined, text: 'The safety engine has paused this connection to protect the number. Automatic viewing resumes when the pause ends.' };
    }
    if (eng.slow) {
      return { ok: false, code: 'paused', text: 'The safety engine has slowed this connection down because of recent warning signs. Automatic viewing waits until sending is back to normal.' };
    }
    if (!this.env.connected()) return { ok: false, code: 'not_connected', text: 'The connection is not connected to WhatsApp right now.' };
    if (!T.inWindow(now, s.timezone, s.activeStartHour, s.activeEndHour)) {
      const until2 = T.nextWindowStart(now, s.timezone, s.activeStartHour, s.activeEndHour);
      return { ok: false, code: 'outside_hours', until: until2, text: `Outside the active hours (${s.activeStartHour}:00 to ${s.activeEndHour === 24 ? '24:00' : s.activeEndHour + ':00'}, ${s.timezone}). Resumes ${new Date(until2).toISOString()}.` };
    }
    return { ok: true };
  }

  // ── Counting ────────────────────────────────────────────────────────
  // The list of past actions is what the caps and the one-like-per-person rule use.
  actionTimes(kind) { return this.actions.filter(a => a.kind === kind).map(a => a.at); }
  countSince(kind, sinceMs) { return this.actions.reduce((n, a) => n + (a.kind === kind && a.at >= sinceMs ? 1 : 0), 0); }
  record(kind, item, at) {
    const a = { kind, key: this.posterKey(item), at };
    this.actions.push(a);
    if (this.store.saveAction) this.store.saveAction(a);
  }
  // When does one more entry fit under `limit` within `windowMs`?
  fitAt(arr, windowMs, limit, now) {
    const inWindow = arr.filter(t => t > now - windowMs);
    if (inWindow.length < limit) return now;
    return inWindow[inWindow.length - limit] + windowMs;
  }
  likedRecently(item, now) {
    const k = this.posterKey(item);
    if (this.actions.some(a => a.kind === 'like' && a.key === k && now - a.at < A.likePerPersonMs)) return true;
    for (const i of this.items.values()) {
      if (i === item || this.posterKey(i) !== k) continue;
      if (i.state === 'viewed' && i.likeDecision === true && !i.likedAt) return true;   // a like already waiting
    }
    return false;
  }

  // ── What is next ────────────────────────────────────────────────────
  // Heads of each person's queue: a status waits for the earlier ones of the same person.
  heads() {
    const first = new Map();
    for (const i of this.pendingItems()) {
      const k = this.posterKey(i);
      const cur = first.get(k);
      if (!cur || i.postedAt < cur.postedAt || (i.postedAt === cur.postedAt && i.id < cur.id)) first.set(k, i);
    }
    return Array.from(first.values());
  }

  viewReadyAt(now) {
    const views = this.actionTimes('view');
    return Math.max(
      this.viewNotBefore,
      this.fitAt(views, HOUR, A.viewsPerHour, now),
      this.fitAt(views, DAY, A.viewsPerDay, now),
    );
  }

  // { item, at } for the next view, or null. Several heads that are due by then are picked at random.
  nextView(now) {
    const heads = this.heads();
    if (!heads.length) return null;
    const minDue = Math.min(...heads.map(h => h.dueAt));
    const at = Math.max(this.viewReadyAt(now), minDue);
    const eligible = heads.filter(h => h.dueAt <= at);
    const item = eligible[Math.floor(this.rand() * eligible.length)];
    return { item, at };
  }

  likePending() {
    return Array.from(this.items.values())
      .filter(i => i.state === 'viewed' && i.likeDecision === true && !i.likedAt && i.likeDueAt)
      .sort((a, b) => a.likeDueAt - b.likeDueAt);
  }

  nextLike(now) {
    const list = this.likePending();
    if (!list.length) return null;
    const item = list[0];
    const likes = this.actionTimes('like');
    return { item, at: Math.max(item.likeDueAt, this.fitAt(likes, DAY, A.likesPerDay, now)) };
  }

  // ── Housekeeping ────────────────────────────────────────────────────
  housekeeping(now) {
    const s = this.settings();
    for (const item of this.items.values()) {
      if (item.state === 'pending' && now - item.postedAt > A.maxAgeMs) this.finishItem(item, 'skipped', 'older than 23 hours');
      else if (item.state === 'pending' && this.deleted.has(item.id)) this.finishItem(item, 'cancelled', 'deleted by the poster');
      else if (item.state === 'viewed' && item.likeDecision === true && !item.likedAt) {
        let drop = null;
        if (this.deleted.has(item.id)) drop = 'deleted before the like';
        else if (now > item.viewedAt + A.likeWindowMs) drop = 'the like could not be sent in time';
        else if (now - item.postedAt > A.maxAgeMs) drop = 'older than 23 hours';
        else if (item.likeDueAt <= now && !T.inWindow(now, s.timezone, s.activeStartHour, s.activeEndHour)) drop = 'outside the active hours';
        if (drop) { item.likeDecision = false; item.reason = drop; this.touch(item, now); }
      }
    }
    if (now - this.lastPurgeAt > 10 * 60_000) {
      this.lastPurgeAt = now;
      const cutoff = now - A.keepMs;
      for (const [id, i] of this.items) if (i.postedAt < cutoff) this.items.delete(id);
      for (const [id, at] of this.deleted) if (at < cutoff) this.deleted.delete(id);
      this.actions = this.actions.filter(a => a.at >= cutoff);
      Promise.resolve(this.store.purge(cutoff)).catch(() => {});
    }
  }

  // ── The loop ────────────────────────────────────────────────────────
  schedule() {
    if (this.stopped) return;
    if (this.timer) { this.clock.clearTimeout(this.timer); this.timer = null; }
    const now = this.now();
    let at = now + A.maxWakeMs;
    const g = this.gate(now);
    if (g.ok) {
      const v = this.nextView(now);
      const l = this.nextLike(now);
      const cand = [v && v.at, l && l.at].filter(x => x !== null && x !== undefined);
      if (cand.length) at = Math.min(at, Math.min(...cand));
    }
    const delay = Math.max(250, at - now);
    this.timer = this.clock.setTimeout(() => { this.timer = null; this.step().catch(() => {}); }, delay);
  }

  async step() {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try { await this.once(); }
    catch (err) { this.log.warn('Auto status step failed', { message: err && err.message }); }
    finally { this.busy = false; this.schedule(); }
  }

  async once() {
    const now = this.now();
    // Settings saved on another instance reach this one through the database.
    const fp = JSON.stringify(this.settings());
    if (this.lastFp === null) this.lastFp = fp;
    else if (fp !== this.lastFp) this.onSettingsChanged();
    this.housekeeping(now);
    const g = this.gate(now);
    if (!g.ok) { this.wasBlocked = true; return; }
    if (this.wasBlocked) { this.wasBlocked = false; this.respread(now); }

    const like = this.nextLike(now);
    if (like && like.at <= now) { await this.doLike(like.item); return; }
    const view = this.nextView(now);
    if (view && view.at <= now) await this.doView(view.item);
  }

  // Why this item must not be viewed or liked right now (null when it may).
  blockReason(item, forLike) {
    const s = this.settings();
    const now = this.now();
    if (this.isDeleted(item)) return 'deleted by the poster';
    if (now - item.postedAt > A.maxAgeMs) return 'older than 23 hours';
    if (this.isIgnored(item, s)) return 'on the ignore list';
    if (!s.autoView) return 'automatic viewing was switched off';
    if (forLike && !s.autoLike) return 'automatic liking was switched off';
    if (!T.inWindow(now, s.timezone, s.activeStartHour, s.activeEndHour)) return 'outside the active hours';
    return null;
  }

  isAccountError(err) {
    return !!(err && (err.safety || err.statusCode === 503 || /not connected/i.test(String(err.message || ''))));
  }

  async doView(item) {
    const now = this.now();
    const why = this.blockReason(item, false);
    if (why) {
      if (why === 'outside the active hours') return;   // the gate reports it; times are moved when the window opens
      if (this.isDeleted(item)) { if (item.state === 'pending') this.finishItem(item, 'cancelled', why); }
      else this.finishItem(item, why.startsWith('automatic') ? 'cancelled' : 'skipped', why);
      return;
    }
    // Whatever happens next, the next view waits a random gap.
    this.viewNotBefore = now + this.between(A.viewGapMs);
    try {
      // The guard runs again immediately before the view is sent (the call can
      // wait in the safety engine's queue, and the status may be deleted meanwhile).
      await this.env.submitView(item, () => { const r = this.blockReason(item, false); if (r) throw skipError(r); });
    } catch (err) {
      return this.viewFailed(item, err);
    }
    const t = this.now();
    this.record('view', item, t);
    item.state = 'viewed';
    item.viewedAt = t;
    item.reason = null;
    this.viewNotBefore = t + this.between(A.viewGapMs);
    this.decideLike(item, t);
    this.touch(item, t);
    this.activity('auto_status_viewed', { statusId: item.id, poster: item.posterPhone || item.poster });
    this.emit('status.auto_viewed', {
      statusKey: { remoteJid: STATUS_JID, id: item.id, participant: item.poster },
      messageId: item.id, poster: item.poster, posterPhone: item.posterPhone,
      postedAt: item.postedAt, viewedAt: t, likeScheduled: item.likeDecision === true,
    });
  }

  viewFailed(item, err) {
    const now = this.now();
    if (err && err.autoSkip) {
      if (item.state === 'pending') {
        if (this.isDeleted(item)) this.finishItem(item, 'cancelled', err.autoSkip);
        else if (err.autoSkip === 'outside the active hours') { /* stays pending; moved when the window opens */ }
        else this.finishItem(item, err.autoSkip.startsWith('automatic') ? 'cancelled' : 'skipped', err.autoSkip);
      }
      return;
    }
    if (this.isAccountError(err)) {
      // Paused, a limit, a full queue or no connection: not this status' fault. Wait, keep it pending.
      const wait = Math.min(6 * HOUR, Math.max(30_000, (err && err.retryAfterMs) || 15_000));
      this.viewNotBefore = Math.max(this.viewNotBefore, now + wait + this.between([0, 15_000]));
      return;
    }
    item.attempts += 1;
    const delays = A.retryDelaysMs;
    if (item.attempts > delays.length) {
      this.finishItem(item, 'failed', `could not be viewed: ${String((err && err.message) || 'error').slice(0, 120)}`);
      return;
    }
    const d = Math.round(delays[item.attempts - 1] * (0.8 + this.rand() * 0.4));
    item.dueAt = Math.max(item.dueAt, now + d);
    item.reason = `retry ${item.attempts} of ${delays.length} after an error`;
    this.touch(item, now);
  }

  decideLike(item, now) {
    const s = this.settings();
    if (!s.autoLike) { item.likeDecision = false; item.reason = null; return; }
    const chance = Math.min(s.likeChance, A.likeChanceMax);
    // The roll happens once per viewed status.
    const rolled = this.rand() * 100 < chance;
    if (!rolled) { item.likeDecision = false; item.reason = 'no like (chance roll)'; return; }
    if (this.likedRecently(item, now)) { item.likeDecision = false; item.reason = 'no like (this person was liked in the last 24 hours)'; return; }
    const day = this.countSince('like', now - DAY) + this.likePending().length;
    if (day >= A.likesPerDay) { item.likeDecision = false; item.reason = 'no like (daily like limit)'; return; }
    item.likeDecision = true;
    item.likeDueAt = now + this.between(A.likeDelayMs);
    item.reason = null;
  }

  async doLike(item) {
    const now = this.now();
    const why = this.blockReason(item, true);
    if (why) { item.likeDecision = false; item.reason = `no like (${why})`; this.touch(item, now); return; }
    try {
      await this.env.submitLike(item, () => { const r = this.blockReason(item, true); if (r) throw skipError(r); });
    } catch (err) {
      return this.likeFailed(item, err);
    }
    const t = this.now();
    this.record('like', item, t);
    item.state = 'liked';
    item.likedAt = t;
    item.reason = null;
    this.touch(item, t);
    this.activity('auto_status_liked', { statusId: item.id, poster: item.posterPhone || item.poster });
    this.emit('status.auto_liked', {
      statusKey: { remoteJid: STATUS_JID, id: item.id, participant: item.poster },
      messageId: item.id, poster: item.poster, posterPhone: item.posterPhone,
      postedAt: item.postedAt, viewedAt: item.viewedAt, likedAt: t,
    });
  }

  likeFailed(item, err) {
    const now = this.now();
    if (err && err.autoSkip) { item.likeDecision = false; item.reason = `no like (${err.autoSkip})`; this.touch(item, now); return; }
    if (this.isAccountError(err)) {
      const wait = Math.min(10 * 60_000, Math.max(20_000, (err && err.retryAfterMs) || 15_000));
      item.likeDueAt = now + wait;
      this.touch(item, now);
      return;
    }
    item.likeAttempts += 1;
    const delays = A.likeRetryDelaysMs;
    if (item.likeAttempts > delays.length) {
      item.likeDecision = false;
      item.reason = 'no like (the like failed after retries)';
    } else {
      item.likeDueAt = now + Math.round(delays[item.likeAttempts - 1] * (0.8 + this.rand() * 0.4));
    }
    this.touch(item, now);
  }

  // ── Reports ─────────────────────────────────────────────────────────
  nextActionAt() {
    const now = this.now();
    const g = this.gate(now);
    if (g.code === 'off') return null;
    const v = this.nextView(now);
    const l = this.nextLike(now);
    const cand = [v && v.at, l && l.at].filter(x => x !== null && x !== undefined);
    if (!cand.length) return null;
    let at = Math.min(...cand);
    if (!g.ok && g.until && g.until > at) at = g.until;
    return at;
  }

  summary() {
    const now = this.now();
    const s = this.settings();
    const g = this.gate(now);
    const mid = T.localMidnight(now, s.timezone);
    const dayStart = Math.max(mid, now - A.keepMs);
    let skipped = 0, failed = 0;
    for (const i of this.items.values()) {
      if (i.updatedAt >= mid && (i.state === 'skipped' || i.state === 'cancelled')) skipped++;
      if (i.updatedAt >= mid && i.state === 'failed') failed++;
    }
    const at = this.nextActionAt();
    const rr = this.env.readReceipts();
    return {
      active: g.ok,
      reason: g.ok ? null : { code: g.code, text: g.text },
      readReceipts: rr,
      readReceiptsWarning: rr === 'none' && s.autoView
        ? 'Read receipts are off on this WhatsApp account. Views and likes will not be visible to the other person while it is off. Turning read receipts on also turns on blue ticks in chats.'
        : null,
      today: { views: this.countSince('view', dayStart), likes: this.countSince('like', dayStart), skipped, failed },
      pending: this.pendingItems().length,
      likesWaiting: this.likePending().length,
      nextActionAt: at ? new Date(at).toISOString() : null,
    };
  }

  recent(limit) {
    return Array.from(this.items.values())
      .filter(i => i.state !== 'pending')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(1, Math.min(limit || 50, A.recentMax)))
      .map(i => ({
        statusId: i.id, poster: i.poster, posterPhone: i.posterPhone,
        postedAt: new Date(i.postedAt).toISOString(),
        state: i.state, reason: i.reason,
        viewedAt: i.viewedAt ? new Date(i.viewedAt).toISOString() : null,
        likedAt: i.likedAt ? new Date(i.likedAt).toISOString() : null,
        likeDecision: i.likeDecision,
        updatedAt: new Date(i.updatedAt).toISOString(),
      }));
  }
}

module.exports = { Runner, skipError, STATUS_JID, NOT_REAL };
