'use strict';

// Mounted at /send (API key) and /sessions/:name/send (dashboard).
const router = require('express').Router({ mergeParams: true });
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { waSendGate }       = require('../rateLimiter');
const { getMessage }       = require('../store');
const { uploadSingleFile, fetchUrlMedia } = require('../media');
const { maxMediaBytes }    = require('../db/connections');
const { route }            = require('../http');
const V                    = require('../validate');

function quoted(jid, id, connId) {
  if (!id) return {};
  const m = getMessage(jid, id, connId);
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

router.post('/text', checkConnection, waSendGate, route('POST /send/text', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const text = V.text(b.text, 'text', { max: 20000 });
  const result = await getSock(req.connId).sendMessage(to, { text }, quoted(to, optQuotedId(b), req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/image', checkConnection, uploadSingleFile, waSendGate, route('POST /send/image', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const viewOnce = V.bool(b.viewOnce, 'viewOnce');
  const qid = optQuotedId(b);
  const { buffer } = await mediaBuffer(req, b);
  const result = await getSock(req.connId).sendMessage(to, { image: buffer, caption, viewOnce }, quoted(to, qid, req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/video', checkConnection, uploadSingleFile, waSendGate, route('POST /send/video', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const viewOnce = V.bool(b.viewOnce, 'viewOnce');
  const qid = optQuotedId(b);
  const { buffer } = await mediaBuffer(req, b);
  const result = await getSock(req.connId).sendMessage(to, { video: buffer, caption, viewOnce }, quoted(to, qid, req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/audio', checkConnection, uploadSingleFile, waSendGate, route('POST /send/audio', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ptt = V.bool(b.ptt, 'ptt');
  const qid = optQuotedId(b);
  const { buffer, mimetype } = await mediaBuffer(req, b);
  const result = await getSock(req.connId).sendMessage(to, { audio: buffer, mimetype: mimetype || 'audio/mp4', ptt }, quoted(to, qid, req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/document', checkConnection, uploadSingleFile, waSendGate, route('POST /send/document', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const caption = V.text(b.caption, 'caption', { max: 2048, required: false }) || '';
  const requestedMime = V.mimetype(b.mimetype);
  const qid = optQuotedId(b);
  const media = await mediaBuffer(req, b);
  const fileName = V.fileName(b.filename || media.name, 'filename');
  const result = await getSock(req.connId).sendMessage(to, {
    document: media.buffer,
    fileName,
    mimetype: media.mimetype || requestedMime || 'application/octet-stream',
    caption,
  }, quoted(to, qid, req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/reaction', checkConnection, waSendGate, route('POST /send/reaction', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const messageId = V.messageId(b.messageId);
  if (b.emoji === undefined) throw new V.ValidationError('`emoji` is required.');
  const emoji = V.emoji(b.emoji, 'emoji', { allowEmpty: true });
  const stored = getMessage(to, messageId, req.connId);
  const msgKey = stored?.key || { remoteJid: to, id: messageId, fromMe: false };
  const result = await getSock(req.connId).sendMessage(to, { react: { text: emoji, key: msgKey } });
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/location', checkConnection, waSendGate, route('POST /send/location', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const latitude  = V.float(b.latitude,  'latitude',  { min: -90,  max: 90 });
  const longitude = V.float(b.longitude, 'longitude', { min: -180, max: 180 });
  const name    = V.line(b.name,    'name',    { max: 256, required: false }) || '';
  const address = V.line(b.address, 'address', { max: 512, required: false }) || '';
  const result = await getSock(req.connId).sendMessage(to,
    { location: { degreesLatitude: latitude, degreesLongitude: longitude, name, address } },
    quoted(to, optQuotedId(b), req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/contact', checkConnection, waSendGate, route('POST /send/contact', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const displayName = V.line(b.contactName, 'contactName', { max: 100 });
  const phone = V.phone(b.contactPhone, 'contactPhone');
  // Every value placed in the vCard is stripped of line breaks and control
  // characters and escaped, so it cannot end a field or inject a new one.
  const fn = V.vcardValue(displayName, 'contactName');
  const vcard = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${fn}`, `TEL;type=CELL;type=VOICE;waid=${phone}:+${phone}`, 'END:VCARD'].join('\n');
  const result = await getSock(req.connId).sendMessage(to,
    { contacts: { displayName, contacts: [{ vcard }] } },
    quoted(to, optQuotedId(b), req.connId));
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/poll', checkConnection, waSendGate, route('POST /send/poll', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const question = V.line(b.question, 'question', { max: 255 });
  const options = V.array(b.options, 'options', { min: 2, max: 12, item: (v, n) => V.line(v, n, { max: 100 }) });
  const multiSelect = V.bool(b.multiSelect, 'multiSelect');
  const result = await getSock(req.connId).sendMessage(to, { poll: { name: question, values: options, selectableCount: multiSelect ? options.length : 1 } });
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/typing', checkConnection, route('POST /send/typing', async (req, res) => {
  const b = V.bodyOf(req);
  const to = V.jid(b.to, 'to');
  const ms = V.int(b.duration, 'duration', { min: 100, max: 10_000, def: 3000 });
  const connId = req.connId;
  await getSock(connId).sendPresenceUpdate('composing', to);
  setTimeout(() => { try { getSock(connId)?.sendPresenceUpdate('paused', to); } catch { /* socket gone */ } }, ms);
  res.json({ success: true, duration: ms });
}));

router.post('/read', checkConnection, route('POST /send/read', async (req, res) => {
  const b = V.bodyOf(req);
  const chatId = V.jid(b.chatId, 'chatId');
  const messageId = V.messageId(b.messageId);
  const participant = b.participant === undefined || b.participant === '' ? '' : V.jid(b.participant, 'participant');
  await getSock(req.connId).readMessages([{ remoteJid: chatId, id: messageId, fromMe: false, participant }]);
  res.json({ success: true });
}));

module.exports = router;
