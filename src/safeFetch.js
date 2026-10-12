'use strict';

// Outbound HTTP that cannot be aimed at the server's own network.
//
//   1. The URL is parsed (the WHATWG parser normalises decimal/hex/octal IP
//      tricks to dotted form), must be http(s), and must not embed credentials.
//   2. The host name is resolved and EVERY returned address is checked. If any
//      is private, loopback, link-local, multicast, reserved or a cloud
//      metadata address, the request is refused.
//   3. The connection is then made to the address that was checked (the socket
//      lookup is pinned), so a second DNS answer cannot redirect it afterwards
//      (DNS rebinding). TLS still validates the certificate for the host name.
//   4. Redirects are never followed implicitly. When they are allowed, every
//      hop goes through steps 1 to 3 again.
//   5. Response bodies are read with a byte limit and a deadline.

const dns   = require('dns');
const net   = require('net');
const http  = require('http');
const https = require('https');
const setting = require('../setting');

class UrlSafetyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UrlSafetyError';
    this.statusCode = 400;
    this.expose = true;
  }
}

// ── Address classification ────────────────────────────────────────────
function ipv4Parts(addr) {
  const p = addr.split('.').map(Number);
  return p.length === 4 && p.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}

function isBlockedIPv4(addr) {
  const p = ipv4Parts(addr);
  if (!p) return true;
  const [a, b, c] = p;
  if (a === 0) return true;                                   // "this network"
  if (a === 10) return true;                                  // private
  if (a === 100 && b >= 64 && b <= 127) return true;          // carrier-grade NAT
  if (a === 127) return true;                                 // loopback
  if (a === 169 && b === 254) return true;                    // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;           // private
  if (a === 192 && b === 0 && c === 0) return true;           // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true;           // documentation
  if (a === 192 && b === 88 && c === 99) return true;         // 6to4 relay anycast
  if (a === 192 && b === 168) return true;                    // private
  if (a === 198 && (b === 18 || b === 19)) return true;      // benchmarking
  if (a === 198 && b === 51 && c === 100) return true;        // documentation
  if (a === 203 && b === 0 && c === 113) return true;         // documentation
  if (a >= 224) return true;                                  // multicast, reserved, broadcast
  return false;
}

// Returns 8 sixteen-bit groups, or null if the text is not an IPv6 address.
function parseIPv6(addr) {
  let a = addr.split('%')[0].toLowerCase();
  if (net.isIP(a) !== 6) return null;
  // Embedded dotted IPv4 tail, e.g. ::ffff:1.2.3.4
  const tail = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = ipv4Parts(tail[2]);
    if (!v4) return null;
    a = tail[1] + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = halves.length === 1 ? head : [...head, ...Array(missing).fill('0'), ...rest];
  const out = groups.map(g => parseInt(g, 16));
  return out.length === 8 && out.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? out : null;
}

function isBlockedIPv6(addr) {
  const g = parseIPv6(addr);
  if (!g) return true;
  // IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4 address.
  if (g.slice(0, 5).every(n => n === 0) && g[5] === 0xffff) {
    return isBlockedIPv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  // Only global unicast 2000::/3 is allowed at all. That already rules out
  // ::, ::1, fc00::/7 (incl. fd00:ec2::254 metadata), fe80::/10, fec0::/10,
  // ff00::/8, IPv4-compatible and NAT64 (64:ff9b::/96).
  if ((g[0] & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0x0000)) return true; // documentation, Teredo
  if (g[0] === 0x2002) return true;                                          // 6to4 (embeds an IPv4)
  if (g[0] === 0x3fff) return true;                                          // documentation
  return false;
}

function isBlockedAddress(addr) {
  const fam = net.isIP(addr);
  if (fam === 4) return isBlockedIPv4(addr);
  if (fam === 6) return isBlockedIPv6(addr);
  return true;
}

// ── URL and DNS checks ────────────────────────────────────────────────
const BLOCKED_MESSAGE = 'The URL points to a private, loopback or internal address, which is not allowed.';

function parseUrl(raw, { requireHttps }) {
  if (typeof raw !== 'string' || !raw.trim()) throw new UrlSafetyError('A URL is required.');
  if (raw.length > 2048) throw new UrlSafetyError('The URL is too long.');
  let u;
  try { u = new URL(raw.trim()); } catch { throw new UrlSafetyError('The URL is not valid.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new UrlSafetyError('The URL must start with http:// or https://.');
  }
  if (requireHttps && u.protocol !== 'https:') {
    throw new UrlSafetyError('The URL must use https://.');
  }
  if (u.username || u.password) throw new UrlSafetyError('The URL must not contain a user name or password.');
  return u;
}

async function resolveChecked(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new UrlSafetyError(BLOCKED_MESSAGE);
    return { address: host, family: net.isIP(host) };
  }
  let records;
  try {
    records = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UrlSafetyError('The host name could not be resolved.');
  }
  if (!records.length) throw new UrlSafetyError('The host name could not be resolved.');
  for (const r of records) {
    if (isBlockedAddress(r.address)) throw new UrlSafetyError(BLOCKED_MESSAGE);
  }
  return { address: records[0].address, family: records[0].family };
}

// Used when a URL is saved (webhook setting).
async function checkUrl(raw, { requireHttps = setting.IS_PRODUCTION } = {}) {
  const u = parseUrl(raw, { requireHttps });
  await resolveChecked(u.hostname);
  return u.href;
}

// ── Request ───────────────────────────────────────────────────────────
function pinnedLookup(target) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    if (options && options.all) return cb(null, [{ address: target.address, family: target.family }]);
    return cb(null, target.address, target.family);
  };
}

function singleRequest(u, target, { method, headers, body, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    let settled = false;
    const done = (fn, val) => { if (!settled) { settled = true; clearTimeout(timer); fn(val); } };

    const req = lib.request({
      method,
      host,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      lookup: pinnedLookup(target),
      agent: false,
      ...(u.protocol === 'https:' && !net.isIP(host) ? { servername: host } : {}),
    }, (res) => {
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        done(reject, Object.assign(new Error('Response is larger than the allowed size.'), { code: 'TOO_LARGE' }));
        return res.destroy();
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          done(reject, Object.assign(new Error('Response is larger than the allowed size.'), { code: 'TOO_LARGE' }));
          return res.destroy();
        }
        chunks.push(chunk);
      });
      res.on('end', () => done(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', (e) => done(reject, e));
      res.on('aborted', () => done(reject, new Error('Connection closed early.')));
    });

    const timer = setTimeout(() => {
      req.destroy();
      done(reject, Object.assign(new Error('Request timed out.'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);

    req.on('error', (e) => done(reject, e));
    if (body) req.write(body);
    req.end();
  });
}

/**
 * safeRequest({ url, method, headers, body, timeoutMs, maxBytes,
 *               maxRedirects, requireHttps })
 * Resolves { status, headers, body: Buffer, finalUrl }.
 * maxRedirects 0 (the default) returns 3xx responses as they are.
 */
async function safeRequest({
  url, method = 'GET', headers = {}, body = null,
  timeoutMs = 15_000, maxBytes = 64 * 1024, maxRedirects = 0,
  requireHttps = setting.IS_PRODUCTION,
}) {
  let current = url;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = parseUrl(current, { requireHttps });
    const target = await resolveChecked(u.hostname);
    const remaining = Math.max(1000, deadline - Date.now());
    const res = await singleRequest(u, target, { method, headers, body, timeoutMs: remaining, maxBytes });
    const isRedirect = res.status >= 300 && res.status < 400 && res.headers.location;
    if (isRedirect && hop < maxRedirects) {
      try { current = new URL(res.headers.location, u).href; }
      catch { throw new UrlSafetyError('The URL redirected to an invalid address.'); }
      continue;
    }
    return { ...res, finalUrl: u.href };
  }
  throw new UrlSafetyError('The URL redirected too many times.');
}

module.exports = { checkUrl, safeRequest, isBlockedAddress, UrlSafetyError };
