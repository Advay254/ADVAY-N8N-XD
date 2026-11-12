'use strict';

// Media handling.
//
//   Inbound   Files are streamed to disk with a running byte count (never
//             buffered whole), under a per-connection size limit, with a small
//             number of downloads at a time. Names are random and unguessable.
//   Serving   Files are only reachable through signed, expiring links
//             (/media/<name>?exp=...&sig=...). The signing key is derived from
//             ENCRYPTION_KEY. Files are served as attachments with a sandbox
//             policy so a hostile file can never run in this site's origin.
//   Outbound  fetchUrlMedia() downloads a user-supplied URL on the server
//             (SSRF-checked, size and time limited) so Baileys gets a Buffer
//             and never fetches a URL itself.
//   Uploads   uploadSingleFile() is multipart handling whose size limit is the
//             connection's own setting.
//   Cleanup   Every inbound file is deleted 7 minutes after it was received and
//             its link stops working then (answering 410 "expired and deleted"):
//             unused media is never kept, so nothing piles up on the disk.
//   S3        Optionally (Settings, S3 storage) a file is uploaded to the owner's bucket and its link
//             lasts for the chosen days instead (src/objectMedia.js). Any problem falls back to the above.
//   Shared    A message that is handled twice at the same moment (a view once photo is kept by the
//             View once page and also delivered to the webhook) is downloaded and stored ONCE. Both
//             callers get the same result.

const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs     = require('fs');
const fsp    = require('fs/promises');
const path   = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline }  = require('stream/promises');
const multer = require('multer');

const setting   = require('../setting');
const { MEDIA_KEEP_MS } = require('./safety/constants');
const log       = require('./log');
const appCrypto = require('./crypto');
const { safeRequest } = require('./safeFetch');
const { ValidationError } = require('./validate');

const MEDIA_DIR = path.join(__dirname, '../data/media');
fs.mkdirSync(MEDIA_DIR, { recursive: true, mode: 0o700 });

const TYPE_INFO = {
  imageMessage:    { dlType: 'image',    ext: 'jpg'  },
  videoMessage:    { dlType: 'video',    ext: 'mp4'  },
  audioMessage:    { dlType: 'audio',    ext: 'ogg'  },
  documentMessage: { dlType: 'document', ext: 'bin'  },
  stickerMessage:  { dlType: 'sticker',  ext: 'webp' },
};

// ── Limited concurrency ───────────────────────────────────────────────────────────
const MAX_CONCURRENT = 3;
const MAX_WAITING    = 30;
let active = 0;
const waiting = [];

function acquireSlot() {
  if (active < MAX_CONCURRENT) { active++; return Promise.resolve(true); }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
  return new Promise(resolve => waiting.push(resolve));
}
function releaseSlot() {
  const next = waiting.shift();
  if (next) next(true); else active--;
}
async function withMediaSlot(fn) {
  if (!(await acquireSlot())) {
    const e = new Error('Too many media transfers are in progress. Try again shortly.');
    e.statusCode = 503; e.expose = true;
    throw e;
  }
  try { return await fn(); } finally { releaseSlot(); }
}

// ── Signed links ──────────────────────────────────────────────────────────────────
const NAME_PATTERN = /^[a-f0-9]{32}\.[a-z0-9]{1,8}$/;
let linkKey = null;
function key() { return linkKey || (linkKey = appCrypto.deriveKey('gw-media-link-v1')); }
const sign = (name, exp) => crypto.createHmac('sha256', key()).update(`${name}.${exp}`).digest('hex');

function signedUrl(name) {
  const exp = Math.floor(Date.now() / 1000) + setting.MEDIA_LINK_TTL_SEC;
  return `${setting.BASE_URL}/media/${name}?exp=${exp}&sig=${sign(name, exp)}`;
}

// 'invalid' (not a link this server made), 'expired' (genuine but past its time), 'ok'.
function checkLink(name, expRaw, sigRaw) {
  if (!NAME_PATTERN.test(name)) return 'invalid';
  const exp = Number(expRaw);
  if (!Number.isInteger(exp)) return 'invalid';
  if (typeof sigRaw !== 'string' || !/^[a-f0-9]{64}$/.test(sigRaw)) return 'invalid';
  if (!crypto.timingSafeEqual(Buffer.from(sigRaw, 'hex'), Buffer.from(sign(name, exp), 'hex'))) return 'invalid';
  return exp * 1000 < Date.now() ? 'expired' : 'ok';
}
const verifyLink = (name, expRaw, sigRaw) => checkLink(name, expRaw, sigRaw) === 'ok';

const EXPIRED_BODY = { success: false, error: 'File expired and deleted. Media is kept for 7 minutes after it is received.' };

const SERVE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', pdf: 'application/pdf',
};

// GET /media/:name
async function serveMedia(req, res) {
  const { name } = req.params;
  // A file kept in the owner's S3 bucket: a signed gateway link that redirects to the bucket (src/objectMedia.js).
  if (name.startsWith('s3_')) return require('./objectMedia').serve(req, res);
  const state = checkLink(name, req.query.exp, req.query.sig);
  if (state === 'invalid') return res.status(404).end();
  // A genuine link that is past its time, or whose file is already gone, says so.
  if (state === 'expired') return res.status(410).json(EXPIRED_BODY);
  const file = path.join(MEDIA_DIR, name);
  try { await fsp.access(file, fs.constants.R_OK); } catch { return res.status(410).json(EXPIRED_BODY); }
  const ext = name.split('.').pop();
  res.set({
    'Content-Type': SERVE_TYPES[ext] || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${name}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  res.sendFile(file, { dotfiles: 'deny' }, (err) => { if (err && !res.headersSent) res.status(410).json(EXPIRED_BODY); });
}

// ── Inbound download ──────────────────────────────────────────────────────────────────────
function declaredLength(raw) {
  if (!raw) return 0;
  if (typeof raw === 'object') {
    if (typeof raw.toNumber === 'function') return raw.toNumber();
    return Number(raw.low || 0);
  }
  return Number(raw) || 0;
}

function safeExt(mimetype, fallback) {
  const sub = String(mimetype || '').split(';')[0].trim().split('/')[1] || '';
  const ext = sub.replace('jpeg', 'jpg').replace('octet-stream', 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase();
  return ext && ext.length <= 8 ? ext : fallback;
}

function cleanDisplayName(name, fallback) {
  const s = String(name || '').replace(/[\u0000-\u001F\u007F‪-‮⁦-⁩]/g, '').replace(/[\\/]+/g, '_').trim();
  return (s || fallback).slice(0, 150);
}

function limitStream(maxBytes) {
  let total = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) {
        const e = new Error('File is larger than the allowed size.');
        e.code = 'TOO_LARGE';
        return cb(e);
      }
      cb(null, chunk);
    },
  });
}

async function downloadMediaOnce(message, maxBytes) {
  const msgContent =
    message.message?.ephemeralMessage?.message ||
    message.message?.viewOnceMessage?.message  ||
    message.message;
  if (!msgContent) return null;

  const msgKey = Object.keys(TYPE_INFO).find(k => msgContent[k]);
  if (!msgKey) return null;

  const mediaMsg = msgContent[msgKey];
  const { dlType, ext: defaultExt } = TYPE_INFO[msgKey];
  const limitMb = Math.round(maxBytes / 1024 / 1024);
  const declared = declaredLength(mediaMsg.fileLength);

  if (declared > maxBytes) {
    return { skipped: true, reason: `File too large: ${(declared / 1024 / 1024).toFixed(1)} MB is over the ${limitMb} MB limit`, mimetype: mediaMsg.mimetype || null, fileSize: declared };
  }

  let acquired = false;
  const name = `${crypto.randomBytes(16).toString('hex')}.${safeExt(mediaMsg.mimetype, defaultExt)}`;
  const finalPath = path.join(MEDIA_DIR, name);
  const tmpPath = `${finalPath}.part`;

  try {
    if (!(await acquireSlot())) {
      return { skipped: true, reason: 'Too many media downloads in progress', mimetype: mediaMsg.mimetype || null };
    }
    acquired = true;

    const source = await downloadContentFromMessage(mediaMsg, dlType);
    await pipeline(source, limitStream(maxBytes), fs.createWriteStream(tmpPath, { mode: 0o600 }));
    await fsp.rename(tmpPath, finalPath);
    const { size } = await fsp.stat(finalPath);
    // Deleted 7 minutes after it arrived (the sweeper below is the backstop after a restart).
    const t = setTimeout(() => { fsp.unlink(finalPath).catch(() => {}); }, MEDIA_KEEP_MS);
    if (t.unref) t.unref();

    let base64;
    if (dlType === 'image' && size < 2 * 1024 * 1024) {
      base64 = (await fsp.readFile(finalPath)).toString('base64');
    }
    // With S3 storage switched on (Settings), the file goes to the bucket and its link lasts for the
    // chosen number of days. Anything that stops that (off, full, too large, unreachable) keeps the 7 minute local link.
    let url = signedUrl(name);
    let expiresInSeconds = setting.MEDIA_LINK_TTL_SEC;
    const stored = await require('./objectMedia').offload({ filePath: finalPath, mimetype: mediaMsg.mimetype, ext: name.split('.').pop(), size });
    if (stored) { url = stored.url; expiresInSeconds = stored.expiresInSeconds; fsp.unlink(finalPath).catch(() => {}); }
    const out = {
      type: dlType,
      mimetype: mediaMsg.mimetype || 'application/octet-stream',
      filename: cleanDisplayName(mediaMsg.fileName, name),
      fileSize: size,
      url,
      expiresInSeconds,
      base64,
    };
    // The bucket key of the stored file, for the View once page. Not enumerable, so it never reaches a webhook payload.
    if (stored && stored.key) Object.defineProperty(out, '_stored', { value: { key: stored.key }, enumerable: false });
    return out;
  } catch (err) {
    fsp.unlink(tmpPath).catch(() => {});
    if (err && err.code === 'TOO_LARGE') {
      return { skipped: true, reason: `File is over the ${limitMb} MB limit`, mimetype: mediaMsg.mimetype || null };
    }
    log.warn('Media download failed', { message: err && err.message });
    return { error: 'Download failed.', mimetype: mediaMsg.mimetype || null };
  } finally {
    if (acquired) releaseSlot();
  }
}

// The same message asked for twice within a short time shares one download and one upload.
const SHARE_MS = 45_000;
const SHARE_MAX = 25;
const shared = new Map();   // "chat|message id|limit" -> promise of the result
function downloadMedia(message, maxBytes) {
  const id = message && message.key && message.key.id;
  if (!id) return downloadMediaOnce(message, maxBytes);
  const k = `${message.key.remoteJid || ''}|${id}|${maxBytes}`;
  const hit = shared.get(k);
  if (hit) return hit;
  const p = downloadMediaOnce(message, maxBytes);
  shared.set(k, p);
  if (shared.size > SHARE_MAX) shared.delete(shared.keys().next().value);
  const t = setTimeout(() => { if (shared.get(k) === p) shared.delete(k); }, SHARE_MS);
  if (t.unref) t.unref();
  return p;
}

// ── Outbound: download a URL on the server ────────────────────────────────────────────────────────
// Returns { buffer, mimetype }. The size limit and a timeout apply, and the
// URL goes through the same SSRF checks as webhooks (including every redirect).
async function fetchUrlMedia(url, maxBytes) {
  return withMediaSlot(async () => {
    let res;
    try {
      res = await safeRequest({ url, method: 'GET', timeoutMs: 30_000, maxBytes, maxRedirects: 3, headers: { 'User-Agent': 'media-fetch/1', Accept: '*/*' } });
    } catch (err) {
      if (err && err.expose) throw err;
      if (err && err.code === 'TOO_LARGE') {
        throw new ValidationError(`The file at the URL is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB limit.`);
      }
      throw new ValidationError('The file could not be downloaded from the URL.');
    }
    if (res.status < 200 || res.status >= 300) throw new ValidationError(`The URL answered with status ${res.status}.`);
    if (!res.body.length) throw new ValidationError('The URL returned an empty file.');
    const ct = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    return { buffer: res.body, mimetype: /^[a-z0-9.+\-]+\/[a-z0-9.+\-]+$/.test(ct) ? ct : undefined };
  });
}

// ── Outbound: multipart uploads with a per-connection limit ───────────────────────────────────────
const uploadSlots = { active: 0, max: 4 };

function uploadSingleFile(req, res, next) {
  if (uploadSlots.active >= uploadSlots.max) {
    return res.status(503).json({ success: false, error: 'Too many uploads in progress. Try again shortly.' });
  }
  uploadSlots.active++;
  let freed = false;
  const free = () => { if (!freed) { freed = true; uploadSlots.active--; } };
  res.on('close', free);
  res.on('finish', free);

  const { maxMediaBytes } = require('./db/connections');
  const limit = maxMediaBytes(req.connection);
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limit, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 },
  }).single('file')(req, res, (err) => {
    if (!err) return next();
    free();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, error: `The file is larger than the ${Math.round(limit / 1024 / 1024)} MB limit for this connection.` });
    }
    return res.status(400).json({ success: false, error: 'The upload could not be read.' });
  });
}

// ── Outbound audio and voice notes ───────────────────────────────────────────────────────────
// WhatsApp plays a voice note only when it is Ogg Opus with the mimetype
// "audio/ogg; codecs=opus". Anything else (mp3, m4a, wav, a wrong mimetype such
// as application/octet-stream) is accepted by WhatsApp's servers, so the send
// "succeeds" and returns a message id, but the phone cannot play it and the
// voice note never shows up. So a voice note is checked here and refused with a
// clear reason when it is not Ogg Opus. Nothing is converted on the server.
function sniffAudio(buf) {
  if (!buf || buf.length < 12) return null;
  const head = buf.subarray(0, 64).toString('latin1');
  if (head.startsWith('OggS')) return head.includes('OpusHead') ? 'ogg-opus' : 'ogg';
  if (head.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'mp3';
  if (head.slice(4, 8) === 'ftyp') return 'mp4';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return 'wav';
  if (head.startsWith('fLaC')) return 'flac';
  if (head.startsWith('#!AMR')) return 'amr';
  return null;
}
const AUDIO_MIME = { 'ogg-opus': 'audio/ogg; codecs=opus', ogg: 'audio/ogg', mp3: 'audio/mpeg', mp4: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', amr: 'audio/amr' };

// Returns { buffer, mimetype, ptt, converted } ready for sock.sendMessage.
function prepareAudio(buffer, declaredMime, wantVoiceNote) {
  const kind = sniffAudio(buffer);
  if (!wantVoiceNote) {
    return { buffer, mimetype: (kind && AUDIO_MIME[kind]) || declaredMime || 'audio/mp4', ptt: false, converted: false };
  }
  if (kind === 'ogg-opus') return { buffer, mimetype: AUDIO_MIME['ogg-opus'], ptt: true, converted: false };
  // The gateway does not convert audio. It only refuses what WhatsApp would accept and never show.
  throw new ValidationError(
    `A voice note must be an Ogg Opus file (.ogg). This file looks like ${kind ? kind.toUpperCase() : 'an unknown audio format'}. ` +
    'Convert it before sending, for example: ffmpeg -i in.mp3 -c:a libopus -b:a 32k -ar 48000 -ac 1 out.ogg. WhatsApp would otherwise accept it and never show it. To send it as an ordinary audio file instead, use ptt=false.');
}

// ── Cleanup ─────────────────────────────────────────────────────────────────────
// Everything older than 7 minutes (partial downloads included) is deleted.
async function cleanupOldMedia(maxAgeMs = MEDIA_KEEP_MS) {
  try {
    const files = await fsp.readdir(MEDIA_DIR);
    const now = Date.now();
    let cleaned = 0;
    for (const file of files) {
      if (file === '.gitkeep') continue;
      const fp = path.join(MEDIA_DIR, file);
      let stats;
      try { stats = await fsp.stat(fp); } catch { continue; }
      if (now - stats.mtimeMs > maxAgeMs) { await fsp.unlink(fp).catch(() => {}); cleaned++; }
    }
    if (cleaned > 0) log.info(`Deleted ${cleaned} expired media file(s).`);
  } catch (e) { log.warn('Media cleanup error', { message: e.message }); }
}

const cleanupTimer = setInterval(() => cleanupOldMedia(), 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();
cleanupOldMedia();

module.exports = {
  downloadMedia, fetchUrlMedia, uploadSingleFile, serveMedia, cleanupOldMedia,
  signedUrl, verifyLink, checkLink, withMediaSlot, MEDIA_DIR, prepareAudio, sniffAudio,
};
