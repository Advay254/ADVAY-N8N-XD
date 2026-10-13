'use strict';

// Time of day helpers for the active hours window. Everything works on epoch
// milliseconds plus an IANA timezone name, using Intl (no extra packages).

const MIN = 60_000;
const formatters = new Map();

function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { formatter(tz); return true; } catch { return false; }
}

function parts(ts, tz) {
  const o = {};
  for (const p of formatter(tz).formatToParts(new Date(ts))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  if (o.hour === 24) o.hour = 0;
  return o;
}

// Hours start..end-1 are active. start > end wraps over midnight (20 to 6).
// end may be 24 (midnight). start === end is not a valid window.
function hourActive(hour, start, end) {
  return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
}

function windowHours(start, end) {
  return start < end ? end - start : 24 - start + end;
}

function inWindow(ts, tz, start, end) {
  return hourActive(parts(ts, tz).hour, start, end);
}

// The first moment at or after ts that is inside the window (minute precision).
function nextWindowStart(ts, tz, start, end) {
  if (inWindow(ts, tz, start, end)) return ts;
  let t = Math.floor(ts / MIN) * MIN;
  for (let i = 0; i < 200; i++) {
    t += 15 * MIN;
    if (inWindow(t, tz, start, end)) {
      let r = t;
      for (let k = 0; k < 15; k++) {
        if (inWindow(r - MIN, tz, start, end)) r -= MIN; else break;
      }
      return Math.max(r, ts);
    }
  }
  return ts + 12 * 60 * MIN;   // not reachable for a valid window
}

// Start of the local calendar day that contains ts.
function localMidnight(ts, tz) {
  const p = parts(ts, tz);
  return ts - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - (((ts % 1000) + 1000) % 1000);
}

module.exports = { isValidTimezone, parts, hourActive, windowHours, inWindow, nextWindowStart, localMidnight };
