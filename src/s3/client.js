'use strict';

// A small S3 client: upload, download, delete, pre-signed links and a connection
// test. Requests go through the same SSRF checked, size and time limited
// transport as webhooks (src/safeFetch.js), so an endpoint that points at a
// private network address is refused. Errors carry a plain explanation.

const crypto = require('crypto');
const { safeRequest } = require('../safeFetch');
const sig = require('./sigv4');
const L   = require('./limits');

// Objects are always stored under this folder of the bucket, so a bucket that is
// shared with something else stays tidy and the key of an object never depends on a setting.
const FOLDER = 'advix';

class S3Error extends Error {
  constructor(message, code, status) { super(message); this.name = 'S3Error'; this.code = code || 'S3Error'; this.status = status || 0; this.expose = true; this.statusCode = 502; }
}

const FRIENDLY = {
  SignatureDoesNotMatch: 'The secret access key is wrong, or the region does not match this storage.',
  InvalidAccessKeyId: 'The access key ID is not known to this storage.',
  AccessDenied: 'The key is valid but is not allowed to write to this bucket. Give it read, write and delete permission on the bucket.',
  NoSuchBucket: 'The bucket was not found. Check the bucket name and the endpoint.',
  PermanentRedirect: 'The bucket is in another region or endpoint. Check the region and the endpoint address.',
  AuthorizationHeaderMalformed: 'The region is wrong for this storage. Check the region.',
  RequestTimeTooSkewed: 'The server clock and the storage clock differ too much.',
  SlowDown: 'The storage asked the gateway to slow down. Try again shortly.',
  EntityTooLarge: 'The storage refused the file as too large.',
  NoSuchKey: 'The file is no longer in the storage.',
};

const bucketPathStyle = (cfg) => (cfg.endpoint ? cfg.forcePathStyle !== false : String(cfg.bucket).includes('.'));

// Where a request for `key` (or the bucket itself when no key) goes.
function target(cfg, key) {
  const region = cfg.region || 'us-east-1';
  let protocol = 'https:';
  let baseHost = `s3.${region}.amazonaws.com`;
  if (cfg.endpoint) { const u = new URL(cfg.endpoint); protocol = u.protocol; baseHost = u.host; }
  const k = key ? `/${key}` : '/';
  if (bucketPathStyle(cfg)) return { protocol, host: baseHost, path: `/${cfg.bucket}${key ? k : ''}` };
  return { protocol, host: `${cfg.bucket}.${baseHost}`, path: k };
}

const objectKey = (purpose, id, ext) => `${FOLDER}/${purpose}/${id}.${ext}`;

function creds(cfg) {
  if (!cfg || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) throw new S3Error('S3 is not fully configured.', 'NotConfigured');
  return { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region || 'us-east-1' };
}

function readError(res) {
  const text = res.body && res.body.length ? res.body.toString('utf8', 0, 4000) : '';
  const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1];
  const raw = (/<Message>([^<]+)<\/Message>/.exec(text) || [])[1];
  const message = FRIENDLY[code] || (res.status === 403 ? FRIENDLY.AccessDenied : res.status === 404 ? FRIENDLY.NoSuchBucket : `The storage answered with status ${res.status}${raw ? `: ${raw.slice(0, 160)}` : ''}.`);
  return new S3Error(message, code || `HTTP${res.status}`, res.status);
}

async function send(cfg, method, key, { body = null, headers = {}, query = [], maxBytes = 64 * 1024 } = {}) {
  const c = creds(cfg);
  const t = target(cfg, key);
  const signed = sig.signRequest({ method, host: t.host, path: t.path, query, headers, payloadHash: body ? sig.sha256Hex(body) : sig.sha256Hex(''), ...c });
  const qs = query.length ? '?' + query.map(([k, v]) => `${sig.uriEncode(k)}=${sig.uriEncode(v)}`).join('&') : '';
  try {
    return await safeRequest({ url: `${t.protocol}//${t.host}${sig.uriEncode(t.path, false)}${qs}`, method, headers: signed.headers, body, timeoutMs: L.REQUEST_TIMEOUT_MS, maxBytes });
  } catch (err) {
    if (err instanceof S3Error) throw err;
    if (err && err.code === 'TOO_LARGE') throw new S3Error('The file in the storage is larger than allowed.', 'TOO_LARGE');
    if (err && err.name === 'UrlSafetyError') throw new S3Error(err.message, 'Unsafe');
    if (err && err.code === 'ETIMEDOUT') throw new S3Error('The storage did not answer in time.', 'Timeout');
    throw new S3Error('The storage could not be reached. Check the endpoint address.', 'Unreachable');
  }
}

async function putObject(cfg, key, buffer, contentType) {
  const res = await send(cfg, 'PUT', key, { body: buffer, headers: { 'content-type': contentType || 'application/octet-stream' } });
  if (res.status < 200 || res.status >= 300) throw readError(res);
}

async function deleteObject(cfg, key) {
  const res = await send(cfg, 'DELETE', key);
  if (res.status === 404) return;   // already gone
  if (res.status < 200 || res.status >= 300) throw readError(res);
}

async function getObject(cfg, key, maxBytes) {
  const res = await send(cfg, 'GET', key, { maxBytes });
  if (res.status !== 200) throw readError(res);
  return res.body;
}

// A link that lets the holder download one object for a short time, without any key.
function presignedGetUrl(cfg, key, seconds = L.PRESIGN_SECONDS, extraQuery = []) {
  const c = creds(cfg);
  const t = target(cfg, key);
  const q = sig.presignQuery({ method: 'GET', host: t.host, path: t.path, query: extraQuery, expires: seconds, ...c });
  return `${t.protocol}//${t.host}${sig.uriEncode(t.path, false)}?${q}`;
}

const publicObjectUrl = (cfg, key) => `${cfg.publicUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;

// Writes a small file, reads it back and deletes it. Throws an S3Error with a plain explanation.
async function testConnection(cfg) {
  const key = objectKey('test', crypto.randomBytes(8).toString('hex'), 'txt');
  const payload = Buffer.from('advix connection test');
  await putObject(cfg, key, payload, 'text/plain');
  let ok = false;
  try {
    const back = await getObject(cfg, key, 1024);
    ok = back.equals(payload);
  } finally {
    await deleteObject(cfg, key).catch(() => {});
  }
  if (!ok) throw new S3Error('The storage returned different data than was written.', 'Mismatch');
  return true;
}

module.exports = { putObject, deleteObject, getObject, presignedGetUrl, publicObjectUrl, testConnection, objectKey, target, S3Error, FOLDER };
