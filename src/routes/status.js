'use strict';

const router  = require('express').Router();
const multer  = require('multer');
const setting = require('../../setting');
const { getSock }         = require('../connection');
const { checkConnection } = require('../middleware');
const { normalizeJid }    = require('../utils');

const upload     = multer({ storage: multer.memoryStorage(), limits: { fileSize: setting.MAX_MEDIA_MB * 1024 * 1024, files: 1 } });
const STATUS_JID = 'status@broadcast';

router.post('/text', checkConnection, async (req, res) => {
  try {
    const { text, backgroundColor = '#075E54', font = 0 } = req.body;
    if (!text) return res.status(400).json({ success: false, error: '`text` is required.' });
    const result = await getSock().sendMessage(STATUS_JID, { text, backgroundColor, font: parseInt(font,10)||0 });
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/image', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const content = req.file ? { image: req.file.buffer, caption } : { image: { url }, caption };
    const result  = await getSock().sendMessage(STATUS_JID, content);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/video', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const content = req.file ? { video: req.file.buffer, caption } : { video: { url }, caption };
    const result  = await getSock().sendMessage(STATUS_JID, content);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/react', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, emoji } = req.body;
    if (!statusOwnerJid || !messageId || !emoji)
      return res.status(400).json({ success: false, error: '`statusOwnerJid`, `messageId`, and `emoji` are required.' });
    await getSock().sendMessage(STATUS_JID, { react: { text: emoji, key: { remoteJid: STATUS_JID, id: messageId, participant: normalizeJid(statusOwnerJid) } } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/view', checkConnection, async (req, res) => { // [PATCH]
  try {
    const { messageId, participant } = req.body;
    if (!messageId || !participant)
      return res.status(400).json({ success: false, error: '`messageId` and `participant` are required.' });
    await getSock().readMessages([{ remoteJid: STATUS_JID, id: messageId, fromMe: false, participant: normalizeJid(participant) }]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/like', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId } = req.body;
    if (!statusOwnerJid || !messageId)
      return res.status(400).json({ success: false, error: '`statusOwnerJid` and `messageId` are required.' });
    await getSock().sendMessage(STATUS_JID, { react: { text: '❤️', key: { remoteJid: STATUS_JID, id: messageId, participant: normalizeJid(statusOwnerJid) } } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/reply', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, text } = req.body;
    if (!statusOwnerJid || !messageId || !text)
      return res.status(400).json({ success: false, error: '`statusOwnerJid`, `messageId`, and `text` are required.' });
    const ownerJid = normalizeJid(statusOwnerJid);
    const result   = await getSock().sendMessage(ownerJid, { text, contextInfo: { stanzaId: messageId, participant: ownerJid, remoteJid: STATUS_JID, quotedMessage: { conversation: '' } } });
    res.json({ success: true, messageId: result.key.id });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
