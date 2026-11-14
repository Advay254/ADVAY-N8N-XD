'use strict';

// Mounted at /send (API key) and /sessions/:name/send (dashboard).
//
// Every outbound action goes through the safety engine (src/safety): it is
// paced, counted against the connection's limits, and queued when it cannot go
// out right now. A request waits up to about 25 seconds and then answers 202
// with a queue id; the outcome arrives as a webhook event.
const router = require('express').Router({ mergeParams: true });
const { checkConnection }  = require('../middleware');
const store                 = require('../store');
const { getMessage }       = store;
const { uploadSingleFile, fetchUrlMedia, prepareAudio } = require('../media');
const { maxMediaBytes }    = require('../db/connections');
const { route }            = require('../http');
const safety               = require('../safety');
const { dispatch, fingerprint } = require('../safety/dispatch');
const { getSock }          = require('../connection');
const V                    = require('../validate');

function quoted(jid, id, connId) {
  if (!id) return {};
  // Received message under this address, then under the other address form of the same chat
  // (phone number or lid), then a message this gateway sent (kept for retries, src/resend.js).
  let m = getMessage(jid, id, connId);
  if (!m) {
    const other = require('../jids').isLid(jid) ? store.pnForLid(connId, jid) : store.lidForPn(connId, jid);
    if (other) m = getMessage(other, id, connId);
  }
  if (!m) { const sent = require('../resend').getSent(connId, { id }); if (sent) m = { key: { id, remoteJid: jid, fromMe: true }, message: sent }; }
  return m ? { quoted: m } : {};
}

function optQuotedId(body) {
  return body.quotedMessageId === undefined || body.quotedMessageId === '' ? undefined : V.messageId(body.quotedMessageId, 'quotedMessageId');
}

// The file comes either as a multipart upload or as a URL that THIS SERVER
// downloads (SSRF-checked, size and time limited). Baileys only ever receives
// a Buffer, never a URL to fetch by itself.
async function mediaBuffer(req, body) {
  if (req.file) return { buffer: req.file.buffer, mimetype: V.mimetype(req.file.mimetype), name: req.file.originalname };
  if (body.url === undefined || body.url === '') throw new V.ValidationError('Provide `file` or `url`.');
  const url = V.text(body.url, 'url', { max: 2048, multiline: false });
  return fetchUrlMedia(url, maxMediaBytes(req.connection));
}

// Refuses early (daily limit used up, paused, queue full, duplicate) before a
// file is downloaded for nothing.
const early = (req, to, ignorePause) => safety.precheck(req.connId, { action: 'message', to, ignorePause });

// Human takeover: a chat paused for the human (or a number on the human-only
// list) refuses bot sends with 409. ignorePause is for deliberate sends by the
// owner through the API and is not for bots.
const pauseFlag = (b) => V.bool(b.ignorePause, 'ignorePause');

router.post('/text', checkConnection, route('POST /send/text', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const text = V.text(b.text, 'text', { max: 20000 });
  const qid = optQuotedId(b);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('text', text), typingChars: text.length,
    history: { type: 'text', text, quotedId: qid },
    run: (sock) => sock.sendMessage(to, { text }, quoted(to, qid, req.connId)),
  });
}));

router.post('/image', checkConnection, uploadSingleFile, route('POST /send/image', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const viewOnce = V.bool(b.viewOnce, 'viewOnce');
  const qid = optQuotedId(b);
  early(req, to, ignorePause);
  const { buffer } = await mediaBuffer(req, b);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('image', caption, buffer),
    history: { type: 'image', text: caption, quotedId: qid },
    run: (sock) => sock.sendMessage(to, { image: buffer, caption, viewOnce }, quoted(to, qid, req.connId)),
  });
}));

router.post('/video', checkConnection, uploadSingleFile, route('POST /send/video', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const viewOnce = V.bool(b.viewOnce, 'viewOnce');
  const qid = optQuotedId(b);
  early(req, to, ignorePause);
  const { buffer } = await mediaBuffer(req, b);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('video', caption, buffer),
    history: { type: 'video', text: caption, quotedId: qid },
    run: (sock) => sock.sendMessage(to, { video: buffer, caption, viewOnce }, quoted(to, qid, req.connId)),
  });
}));

router.post('/audio', checkConnection, uploadSingleFile, route('POST /send/audio', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const ptt = V.bool(b.ptt, 'ptt');
  const qid = optQuotedId(b);
  early(req, to, ignorePause);
  const media = await mediaBuffer(req, b);
  // A voice note (ptt) must be Ogg Opus or WhatsApp accepts it and never shows it.
  const audio = prepareAudio(media.buffer, media.mimetype, ptt);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('audio', audio.buffer),
    history: { type: 'audio', text: '', quotedId: qid },
    run: (sock) => sock.sendMessage(to, { audio: audio.buffer, mimetype: audio.mimetype, ptt: audio.ptt }, quoted(to, qid, req.connId)),
  });
}));

router.post('/document', checkConnection, uploadSingleFile, route('POST /send/document', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const requestedMime = V.mimetype(b.mimetype);
  const qid = optQuotedId(b);
  early(req, to, ignorePause);
  const media = await mediaBuffer(req, b);
  const fileName = V.fileName(b.filename || media.name, 'filename');
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('document', caption, fileName, media.buffer),
    history: { type: 'document', text: caption || fileName, quotedId: qid },
    run: (sock) => sock.sendMessage(to, {
      document: media.buffer,
      fileName,
      mimetype: media.mimetype || requestedMime || 'application/octet-stream',
      caption,
    }, quoted(to, qid, req.connId)),
  });
}));

router.post('/reaction', checkConnection, route('POST /send/reaction', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const messageId = V.messageId(b.messageId);
  if (b.emoji === undefined) throw new V.ValidationError('`emoji` is required.');
  const emoji = V.emoji(b.emoji, 'emoji', { allowEmpty: true });
  const stored = getMessage(to, messageId, req.connId);
  const msgKey = stored?.key || { remoteJid: to, id: messageId, fromMe: false };
  await dispatch(req, res, {
    action: 'reaction', to, ignorePause,
    run: (sock) => sock.sendMessage(to, { react: { text: emoji, key: msgKey } }),
  });
}));

router.post('/location', checkConnection, route('POST /send/location', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const latitude  = V.float(b.latitude,  'latitude',  { min: -90,  max: 90 });
  const longitude = V.float(b.longitude, 'longitude', { min: -180, max: 180 });
  const name    = V.line(b.name,    'name',    { max: 256, required: false }) || '';
  const address = V.line(b.address, 'address', { max: 512, required: false }) || '';
  const qid = optQuotedId(b);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('location', latitude, longitude, name, address),
    history: { type: 'location', text: name || address, quotedId: qid },
    run: (sock) => sock.sendMessage(to,
      { location: { degreesLatitude: latitude, degreesLongitude: longitude, name, address } },
      quoted(to, qid, req.connId)),
  });
}));

router.post('/contact', checkConnection, route('POST /send/contact', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const displayName = V.line(b.contactName, 'contactName', { max: 100 });
  const phone = V.phone(b.contactPhone, 'contactPhone');
  // Every value placed in the vCard is stripped of line breaks and control
  // characters and escaped, so it cannot end a field or inject a new one.
  const fn = V.vcardValue(displayName, 'contactName');
  const vcard = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${fn}`, `TEL;type=CELL;type=VOICE;waid=${phone}:+${phone}`, 'END:VCARD'].join('\n');
  const qid = optQuotedId(b);
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('contact', displayName, phone),
    history: { type: 'contact', text: displayName, quotedId: qid },
    run: (sock) => sock.sendMessage(to,
      { contacts: { displayName, contacts: [{ vcard }] } },
      quoted(to, qid, req.connId)),
  });
}));

router.post('/poll', checkConnection, route('POST /send/poll', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ignorePause = pauseFlag(b);
  const question = V.line(b.question, 'question', { max: 255 });
  const options = V.array(b.options, 'options', { min: 2, max: 12, item: (v, n) => V.line(v, n, { max: 100 }) });
  const multiSelect = V.bool(b.multiSelect, 'multiSelect');
  // Polls count as messages.
  await dispatch(req, res, {
    action: 'message', to, ignorePause, fingerprint: fingerprint('poll', question, ...options),
    history: { type: 'poll', text: question },
    run: (sock) => sock.sendMessage(to, { poll: { name: question, values: options, selectableCount: multiSelect ? options.length : 1 } }),
  });
}));

// Buttons, list and template messages (v1.6.4), in their own file.
require('./sendInteractive')(router, { checkConnection, route, dispatch, fingerprint, quoted, optQuotedId, pauseFlag });

// Typing and read receipts are only ever sent because a caller asked for them
// here. They are not counted as messages, but a protected pause still blocks them.
router.post('/typing', checkConnection, route('POST /send/typing', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ms = V.int(b.duration, 'duration', { min: 100, max: 10_000, def: 3000 });
  const connId = req.connId;
  safety.guard(connId);
  await getSock(connId).explicit.sendPresenceUpdate('composing', to);
  setTimeout(() => { try { getSock(connId)?.explicit.sendPresenceUpdate('paused', to); } catch { /* socket gone */ } }, ms);
  res.json({ success: true, duration: ms });
}));

router.post('/read', checkConnection, route('POST /send/read', async (req, res) => {
  const b = V.bodyOf(req);
  const chatId = V.jid(b.chatId, 'chatId');
  const messageId = V.messageId(b.messageId);
  const participant = b.participant === undefined || b.participant === '' ? '' : V.jid(b.participant, 'participant');
  safety.guard(req.connId);
  await getSock(req.connId).explicit.readMessages([{ remoteJid: chatId, id: messageId, fromMe: false, participant }]);
  res.json({ success: true });
}));

router._internals = { quoted };   // test hook
module.exports = router;
