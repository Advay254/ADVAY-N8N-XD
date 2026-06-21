'use strict';

/**
 * POST /status/text      Post a text story
 * POST /status/image     Post an image story
 * POST /status/video     Post a video story
 * POST /status/react     React to someone's status with an emoji
 * POST /status/like      Like a status (sends ❤️)
 * POST /status/reply     Reply to a status (sends a private message)
 *
 * Note on "repost": WhatsApp has no native repost API. You would need to
 * download the status media (via the inbound webhook URL) and re-upload
 * it via POST /status/image or /status/video — fully supported here.
 */

const router  = require('express').Router();
const multer  = require('multer');
const setting = require('../../setting');

const { getSock }         = require('../connection');
const { checkConnection } = require('../middleware');
const { normalizeJid }    = require('../utils');

const MAX_BYTES = setting.MAX_MEDIA_MB * 1024 * 1024;
const upload    = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

const STATUS_JID = 'status@broadcast';

// ─── POST /status/text ────────────────────────────────────────────────
// backgroundColor: hex string e.g. '#075E54'
// font: 0–4  (WhatsApp font index)
router.post('/text', checkConnection, async (req, res) => {
  try {
    const { text, backgroundColor = '#075E54', font = 0 } = req.body;

    if (!text) return res.status(400).json({ success: false, error: '`text` is required.' });

    const result = await getSock().sendMessage(STATUS_JID, {
      text,
      backgroundColor,
      font: parseInt(font, 10) || 0,
    });

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /status/image ───────────────────────────────────────────────
router.post('/image', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) {
      return res.status(400).json({ success: false, error: 'Provide `file` (multipart) or `url` (JSON).' });
    }

    const content = req.file
      ? { image: req.file.buffer, caption }
      : { image: { url },         caption };

    const result = await getSock().sendMessage(STATUS_JID, content);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /status/video ───────────────────────────────────────────────
router.post('/video', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) {
      return res.status(400).json({ success: false, error: 'Provide `file` (multipart) or `url` (JSON).' });
    }

    const content = req.file
      ? { video: req.file.buffer, caption }
      : { video: { url },         caption };

    const result = await getSock().sendMessage(STATUS_JID, content);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /status/react ───────────────────────────────────────────────
// React to someone else's status with a custom emoji.
// statusOwnerJid: the JID of the person whose status you're reacting to
// messageId:      the ID of their status message (from the status.received webhook)
// emoji:          any single emoji e.g. "🔥"
router.post('/react', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, emoji } = req.body;

    if (!statusOwnerJid || !messageId || !emoji) {
      return res.status(400).json({
        success: false,
        error:   '`statusOwnerJid`, `messageId`, and `emoji` are required.',
      });
    }

    const ownerJid = normalizeJid(statusOwnerJid);

    await getSock().sendMessage(STATUS_JID, {
      react: {
        text: emoji,
        key: {
          remoteJid:   STATUS_JID,
          id:          messageId,
          participant: ownerJid,   // identifies whose status this is
        },
      },
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /status/like ────────────────────────────────────────────────
// Shorthand for reacting with ❤️
router.post('/like', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId } = req.body;

    if (!statusOwnerJid || !messageId) {
      return res.status(400).json({
        success: false,
        error:   '`statusOwnerJid` and `messageId` are required.',
      });
    }

    const ownerJid = normalizeJid(statusOwnerJid);

    await getSock().sendMessage(STATUS_JID, {
      react: {
        text: '❤️',
        key: {
          remoteJid:   STATUS_JID,
          id:          messageId,
          participant: ownerJid,
        },
      },
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /status/reply ───────────────────────────────────────────────
// Reply to a status — delivered as a private message to the status owner,
// with the status message as context (shows up as "Replied to your status").
router.post('/reply', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, text } = req.body;

    if (!statusOwnerJid || !messageId || !text) {
      return res.status(400).json({
        success: false,
        error:   '`statusOwnerJid`, `messageId`, and `text` are required.',
      });
    }

    const ownerJid = normalizeJid(statusOwnerJid);

    // Send private message to owner with status context info
    const result = await getSock().sendMessage(ownerJid, {
      text,
      contextInfo: {
        stanzaId:      messageId,
        participant:   ownerJid,
        remoteJid:     STATUS_JID,
        quotedMessage: { conversation: '' },
      },
    });

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
