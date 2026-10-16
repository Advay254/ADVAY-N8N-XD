'use strict';

// Duplicate send protection. A send request may carry an Idempotency-Key header
// (or an idempotencyKey field in a JSON body), 1 to 128 printable characters.
//
//   - The same key on the same connection within 3 minutes does not send again:
//     the original answer is returned with "duplicate": true added. A 202 answer
//     is repeated with the same queue id.
//   - If the first request is still running, the second waits for it and gets
//     the same answer.
//   - The same key with a different request answers 422.
//   - Only successful answers (2xx, including 202) are remembered. A refused or
//     failed request sent nothing, so retrying it with the same key runs it again.
//   - Keys live in memory only, per connection, for exactly 3 minutes. A restart
//     forgets them. Requests without a key are untouched.
//
// Multipart uploads are compared by their type and size (the file itself is
// read later, by the upload handler), so for a file upload the key identifies
// the request; JSON requests are compared field by field.

const crypto = require('crypto');
const C = require('./safety/constants');

const KEEP_MS = C.RETENTION.idempotencyMs;
const MAX_KEYS = 10_000;           // memory safety net across all connections
const KEY_RE = /^[\x21-\x7e]{1,128}$/;   // printable ASCII, no spaces

const entries = new Map();         // "<connectionId>\0<key>" -> { fp, at, done, status, body, waiters }

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

function fingerprintOf(req, body) {
  const h = crypto.createHash('sha256');
  h.update(`${req.method}\0${req.baseUrl.replace(/^\/sessions\/[^/]+/, '')}${req.path}\0`);
  const type = String(req.headers['content-type'] || '');
  if (/^multipart\//i.test(type)) h.update(`multipart\0${req.headers['content-length'] || ''}`);
  else h.update(stable(body && typeof body === 'object' ? body : {}));
  return h.digest('hex');
}

function expired(e, now) { return now - e.at >= KEEP_MS; }

function sweep(now = Date.now()) {
  let n = 0;
  for (const [k, e] of entries) if (e.done && expired(e, now)) { entries.delete(k); n++; }
  return n;
}

function replay(res, e) {
  res.set('Idempotent-Replay', 'true');
  const body = e.body && typeof e.body === 'object' && !Array.isArray(e.body) ? { ...e.body, duplicate: true } : e.body;
  return res.status(e.status).json(body);
}

function middleware(req, res, next) {
  if (req.method !== 'POST') return next();
  const header = req.headers['idempotency-key'];
  const fromBody = req.body && typeof req.body === 'object' ? req.body.idempotencyKey : undefined;
  if (header === undefined && fromBody === undefined) return next();

  const bad = (error) => res.status(400).json({ success: false, error, rule: 'invalid_idempotency_key' });
  const pick = (v) => (Array.isArray(v) ? v[0] : v);
  const h = header === undefined ? undefined : pick(header);
  if (h !== undefined && (typeof h !== 'string' || !KEY_RE.test(h))) return bad('The Idempotency-Key header must be 1 to 128 printable characters with no spaces.');
  if (fromBody !== undefined && (typeof fromBody !== 'string' || !KEY_RE.test(fromBody))) return bad('The idempotencyKey field must be a string of 1 to 128 printable characters with no spaces.');
  if (h !== undefined && fromBody !== undefined && h !== fromBody) return bad('The Idempotency-Key header and the idempotencyKey field are both set and different. Send only one.');
  const key = h !== undefined ? h : fromBody;

  // The key is not part of the request itself.
  let compare = req.body;
  if (req.body && typeof req.body === 'object' && 'idempotencyKey' in req.body) {
    compare = { ...req.body }; delete compare.idempotencyKey; delete req.body.idempotencyKey;
  }
  const fp = fingerprintOf(req, compare);
  const id = `${req.connId}\0${key}`;
  const now = Date.now();

  const existing = entries.get(id);
  if (existing && existing.done && expired(existing, now)) entries.delete(id);
  const e = entries.get(id);

  if (e) {
    if (e.fp !== fp) {
      return res.status(422).json({
        success: false, rule: 'idempotency_key_reused',
        error: 'This Idempotency-Key was already used for a different request within the last 3 minutes. Use a new key for a new request.',
      });
    }
    if (e.done) return replay(res, e);
    e.waiters.push(res);          // still running: answered with the same result when it finishes
    return undefined;
  }

  const entry = { fp, at: now, done: false, status: 0, body: null, waiters: [] };
  entries.set(id, entry);
  if (entries.size > MAX_KEYS) { for (const [k, v] of entries) { if (v.done) { entries.delete(k); break; } } }

  const json = res.json.bind(res);
  res.json = (body) => {
    res.json = json;
    entry.status = res.statusCode;
    entry.body = body;
    entry.done = true;
    const ok = entry.status >= 200 && entry.status < 300;
    if (!ok) entries.delete(id);   // nothing was sent: a retry runs again
    const waiting = entry.waiters.splice(0);
    const out = json(body);
    for (const w of waiting) { try { replay(w, entry); } catch { /* the client went away */ } }
    return out;
  };
  // A request that ended without any answer must not block the key.
  res.on('close', () => { if (!entry.done) { entries.delete(id); for (const w of entry.waiters.splice(0)) { try { w.status(503).json({ success: false, error: 'The first request with this key did not finish. Retry.' }); } catch { /* gone */ } } } });
  return next();
}

module.exports = { middleware, sweep, KEEP_MS, _entries: entries };
