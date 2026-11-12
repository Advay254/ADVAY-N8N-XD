'use strict';

// AWS Signature Version 4 for S3, with no dependency. Used for header signed
// requests (upload, delete, download, test) and for pre-signed download links.
// Works with every S3 compatible provider (AWS, Cloudflare R2, Backblaze B2,
// DigitalOcean Spaces, MinIO and others). Verified against the examples in the
// AWS documentation (see the tests).

const crypto = require('crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

// RFC 3986 encoding as AWS wants it. "/" is kept in a path and encoded in a query.
function uriEncode(value, encodeSlash = true) {
  let out = '';
  for (const byte of Buffer.from(String(value), 'utf8')) {
    const c = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(c)) out += c;
    else if (c === '/' && !encodeSlash) out += '/';
    else out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

function stamps(date) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');   // 20130524T000000Z
  return { amzDate: iso, day: iso.slice(0, 8) };
}

function signingKey(secret, day, region, service) {
  return hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');
}

const canonicalQuery = (pairs) => pairs
  .map(([k, v]) => [uriEncode(k), uriEncode(v)])
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  .map(([k, v]) => `${k}=${v}`).join('&');

function stringToSign(amzDate, scope, canonicalRequest) {
  return ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
}

/**
 * Headers for a signed request.
 * input: { method, host, path (not encoded), query ([[k, v]]), headers ({name: value}), payloadHash,
 *          accessKeyId, secretAccessKey, region, service, date }
 * returns { headers (all headers to send, lower case names), signature, canonicalRequest }
 */
function signRequest(input) {
  const { method, host, path, query = [], accessKeyId, secretAccessKey, region, service = 's3', date = new Date() } = input;
  const payloadHash = input.payloadHash || sha256Hex('');
  const { amzDate, day } = stamps(date);
  const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  for (const [k, v] of Object.entries(input.headers || {})) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map(n => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [method, uriEncode(path, false), canonicalQuery(query), canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const signature = crypto.createHmac('sha256', signingKey(secretAccessKey, day, region, service)).update(stringToSign(amzDate, scope, canonicalRequest)).digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers, signature, canonicalRequest };
}

/**
 * The query string of a pre-signed URL (method GET by default).
 * input: { method, host, path, query, accessKeyId, secretAccessKey, region, service, expires (seconds), date }
 * returns the full encoded query string, ending with X-Amz-Signature.
 */
function presignQuery(input) {
  const { method = 'GET', host, path, query = [], accessKeyId, secretAccessKey, region, service = 's3', expires, date = new Date() } = input;
  const { amzDate, day } = stamps(date);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const pairs = [
    ...query,
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const cq = canonicalQuery(pairs);
  const canonicalRequest = [method, uriEncode(path, false), cq, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const signature = crypto.createHmac('sha256', signingKey(secretAccessKey, day, region, service)).update(stringToSign(amzDate, scope, canonicalRequest)).digest('hex');
  return `${cq}&X-Amz-Signature=${signature}`;
}

module.exports = { signRequest, presignQuery, uriEncode, sha256Hex, stamps };
