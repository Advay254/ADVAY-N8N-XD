'use strict';

const router  = require('express').Router();
const multer  = require('multer');
const setting = require('../../setting');
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { waSendGate }       = require('../rateLimiter');
const { normalizeJid }     = require('../utils');
const { getMessage }       = require('../store');
const { logMessage }       = require('../db/chatLog'); // [PATCH] no-op when DATABASE_URL unset

const MAX_BYTES = setting.MAX_MEDIA_MB * 1024 * 1024;
const upload    = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

function quoted(jid, id) { if (!id) return {}; const m = getMessage(jid, id); return m ? { quoted: m } : {}; }

router.post('/text', checkConnection, waSendGate, async (req, res) => {
  try {
    const { to, text, quotedMessageId } = req.body;
    if (!to || !text) return res.status(400).json({ success: false, error: '`to` and `text` are required.' });
    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(jid, { text: String(text) }, quoted(jid, quotedMessageId));
    logMessage({ chatId: jid, messageId: result.key.id, fromMe: true, role: 'assistant', content: String(text), messageType: 'text' }).catch(() => null); // [PATCH]
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/image', checkConnection, upload.single('file'), waSendGate, async (req, res) => {
  try {
    const { to, caption = '', url, quotedMessageId, viewOnce } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const jid       = normalizeJid(to);
    const isViewOnce = viewOnce === true || viewOnce === 'true'; // [PATCH]
    const content = req.file
      ? { image: req.file.buffer, caption, viewOnce: isViewOnce }
      : { image: { url }, caption, viewOnce: isViewOnce };
    const result  = await getSock().sendMessage(jid, content, quoted(jid, quotedMessageId));
    logMessage({ chatId: jid, messageId: result.key.id, fromMe: true, role: 'assistant', content: caption, messageType: 'image' }).catch(() => null); // [PATCH]
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/video', checkConnection, upload.single('file'), waSendGate, async (req, res) => {
  try {
    const { to, caption = '', url, quotedMessageId, viewOnce } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const jid       = normalizeJid(to);
    const isViewOnce = viewOnce === true || viewOnce === 'true'; // [PATCH]
    const content = req.file
      ? { video: req.file.buffer, caption, viewOnce: isViewOnce }
      : { video: { url }, caption, viewOnce: isViewOnce };
    const result  = await getSock().sendMessage(jid, content, quoted(jid, quotedMessageId));
    logMessage({ chatId: jid, messageId: result.key.id, fromMe: true, role: 'assistant', content: caption, messageType: 'video' }).catch(() => null); // [PATCH]
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/audio', checkConnection, upload.single('file'), waSendGate, async (req, res) => {
  try {
    const { to, url, ptt, quotedMessageId } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const jid    = normalizeJid(to);
    const isPtt  = ptt === true || ptt === 'true';
    const content = req.file
      ? { audio: req.file.buffer, mimetype: req.file.mimetype || 'audio/mp4', ptt: isPtt }
      : { audio: { url }, ptt: isPtt };
    const result = await getSock().sendMessage(jid, content, quoted(jid, quotedMessageId));
    logMessage({ chatId: jid, messageId: result.key.id, fromMe: true, role: 'assistant', content: null, messageType: 'audio' }).catch(() => null); // [PATCH]
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/document', checkConnection, upload.single('file'), waSendGate, async (req, res) => {
  try {
    const { to, url, filename, caption = '', mimetype, quotedMessageId } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const jid = normalizeJid(to);
    const content = req.file
      ? { document: req.file.buffer, fileName: filename || req.file.originalname || 'file', mimetype: req.file.mimetype || mimetype || 'application/octet-stream', caption }
      : { document: { url }, fileName: filename || 'file', mimetype: mimetype || 'application/octet-stream', caption };
    const result = await getSock().sendMessage(jid, content, quoted(jid, quotedMessageId));
    logMessage({ chatId: jid, messageId: result.key.id, fromMe: true, role: 'assistant', content: caption || filename || null, messageType: 'document' }).catch(() => null); // [PATCH]
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/reaction', checkConnection, waSendGate, async (req, res) => {
  try {
    const { to, messageId, emoji } = req.body;
    if (!to || !messageId || emoji === undefined) return res.status(400).json({ success: false, error: '`to`, `messageId`, and `emoji` are required.' });
    const jid    = normalizeJid(to);
    const stored = getMessage(jid, messageId);
    const msgKey = stored?.key || { remoteJid: jid, id: messageId, fromMe: false };
    const result = await getSock().sendMessage(jid, { react: { text: String(emoji), key: msgKey } });
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/location', checkConnection, waSendGate, async (req, res) => {
  try {
    const { to, latitude, longitude, name = '', address = '', quotedMessageId } = req.body;
    if (!to || latitude === undefined || longitude === undefined) return res.status(400).json({ success: false, error: '`to`, `latitude`, `longitude` required.' });
    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(jid, { location: { degreesLatitude: parseFloat(latitude), degreesLongitude: parseFloat(longitude), name, address } }, quoted(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/contact', checkConnection, waSendGate, async (req, res) => {
  try {
    const { to, contactName, contactPhone, quotedMessageId } = req.body;
    if (!to || !contactName || !contactPhone) return res.status(400).json({ success: false, error: '`to`, `contactName`, `contactPhone` required.' });
    const jid   = normalizeJid(to);
    const phone = String(contactPhone).replace(/^\+/, '');
    const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${contactName}\nTEL;type=CELL;type=VOICE;waid=${phone}:+${phone}\nEND:VCARD`;
    const result = await getSock().sendMessage(jid, { contacts: { displayName: contactName, contacts: [{ vcard }] } }, quoted(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/poll', checkConnection, waSendGate, async (req, res) => {
  try {
    const { to, question, options: opts, multiSelect = false } = req.body;
    if (!to || !question || !Array.isArray(opts) || opts.length < 2) return res.status(400).json({ success: false, error: '`to`, `question`, `options` (min 2) required.' });
    if (opts.length > 12) return res.status(400).json({ success: false, error: 'Max 12 options.' });
    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(jid, { poll: { name: question, values: opts.map(String), selectableCount: multiSelect ? opts.length : 1 } });
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/typing', checkConnection, async (req, res) => {
  try {
    const { to, duration = 3000 } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });
    const jid = normalizeJid(to);
    const ms  = Math.min(parseInt(duration, 10) || 3000, 10_000);
    await getSock().sendPresenceUpdate('composing', jid);
    setTimeout(() => getSock()?.sendPresenceUpdate('paused', jid), ms);
    res.json({ success: true, duration: ms });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/read', checkConnection, async (req, res) => {
  try {
    const { chatId, messageId, participant = '' } = req.body;
    if (!chatId || !messageId) return res.status(400).json({ success: false, error: '`chatId` and `messageId` required.' });
    await getSock().readMessages([{ remoteJid: normalizeJid(chatId), id: messageId, fromMe: false, participant }]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
