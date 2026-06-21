'use strict';

/**
 * POST /send/*
 * All outbound message sending. Supports:
 *   text, image, video, audio, document, reaction,
 *   location, contact card, poll, typing indicator, read receipt
 *
 * Media can be supplied as:
 *   • multipart/form-data  with a `file` field  (binary upload)
 *   • application/json     with a `url` field   (Baileys fetches it)
 */

const router  = require('express').Router();
const multer  = require('multer');
const setting = require('../../setting');

const { getSock }            = require('../connection');
const { checkConnection }    = require('../middleware');
const { normalizeJid }       = require('../utils');
const { getMessage }         = require('../store');

const MAX_BYTES = setting.MAX_MEDIA_MB * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: MAX_BYTES, files: 1 },
});

// ─── Helper: build `quoted` option from stored message ───────────────
function quotedOption(jid, quotedMessageId) {
  if (!quotedMessageId) return {};
  const msg = getMessage(jid, quotedMessageId);
  return msg ? { quoted: msg } : {};
}

// ════════════════════════════════════════════════════════════
//  POST /send/text
// ════════════════════════════════════════════════════════════
router.post('/text', checkConnection, async (req, res) => {
  try {
    const { to, text, quotedMessageId } = req.body;

    if (!to || !text) {
      return res.status(400).json({ success: false, error: '`to` and `text` are required.' });
    }

    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(
      jid,
      { text: String(text) },
      quotedOption(jid, quotedMessageId),
    );

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/image
// ════════════════════════════════════════════════════════════
router.post('/image', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { to, caption = '', url, quotedMessageId } = req.body;
    if (!to)                   return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url)     return res.status(400).json({ success: false, error: 'Provide `file` (multipart) or `url` (JSON).' });

    const jid     = normalizeJid(to);
    const content = req.file
      ? { image: req.file.buffer,   caption }
      : { image: { url },           caption };

    const result  = await getSock().sendMessage(jid, content, quotedOption(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/video
// ════════════════════════════════════════════════════════════
router.post('/video', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { to, caption = '', url, quotedMessageId } = req.body;
    if (!to)               return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });

    const jid     = normalizeJid(to);
    const content = req.file
      ? { video: req.file.buffer, caption }
      : { video: { url },         caption };

    const result  = await getSock().sendMessage(jid, content, quotedOption(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/audio
//  Set ptt=true to send as a voice note (push-to-talk)
// ════════════════════════════════════════════════════════════
router.post('/audio', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { to, url, ptt, quotedMessageId } = req.body;
    if (!to)               return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });

    const jid    = normalizeJid(to);
    const isPtt  = ptt === true || ptt === 'true';

    const content = req.file
      ? { audio: req.file.buffer, mimetype: req.file.mimetype || 'audio/mp4', ptt: isPtt }
      : { audio: { url },                                                       ptt: isPtt };

    const result = await getSock().sendMessage(jid, content, quotedOption(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/document
// ════════════════════════════════════════════════════════════
router.post('/document', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { to, url, filename, caption = '', mimetype, quotedMessageId } = req.body;
    if (!to)               return res.status(400).json({ success: false, error: '`to` is required.' });
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });

    const jid = normalizeJid(to);

    const content = req.file
      ? {
          document: req.file.buffer,
          fileName: filename || req.file.originalname || 'file',
          mimetype: req.file.mimetype || mimetype || 'application/octet-stream',
          caption,
        }
      : {
          document: { url },
          fileName: filename || 'file',
          mimetype: mimetype || 'application/octet-stream',
          caption,
        };

    const result = await getSock().sendMessage(jid, content, quotedOption(jid, quotedMessageId));
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/reaction
//  Send or remove an emoji reaction on any message.
//  emoji: '' (empty string) removes an existing reaction.
// ════════════════════════════════════════════════════════════
router.post('/reaction', checkConnection, async (req, res) => {
  try {
    const { to, messageId, emoji } = req.body;

    if (!to || !messageId || emoji === undefined) {
      return res.status(400).json({
        success: false,
        error:   '`to`, `messageId`, and `emoji` are required. Use "" to remove a reaction.',
      });
    }

    const jid = normalizeJid(to);

    // Look up stored message to get accurate fromMe flag;
    // fall back to a generic key if not in store (e.g. old messages).
    const stored  = getMessage(jid, messageId);
    const msgKey  = stored?.key || { remoteJid: jid, id: messageId, fromMe: false };

    const result = await getSock().sendMessage(jid, {
      react: { text: String(emoji), key: msgKey },
    });

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/location
// ════════════════════════════════════════════════════════════
router.post('/location', checkConnection, async (req, res) => {
  try {
    const { to, latitude, longitude, name = '', address = '', quotedMessageId } = req.body;

    if (!to || latitude === undefined || longitude === undefined) {
      return res.status(400).json({ success: false, error: '`to`, `latitude`, and `longitude` are required.' });
    }

    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(jid, {
      location: {
        degreesLatitude:  parseFloat(latitude),
        degreesLongitude: parseFloat(longitude),
        name,
        address,
      },
    }, quotedOption(jid, quotedMessageId));

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/contact
//  Sends a vCard contact card.
// ════════════════════════════════════════════════════════════
router.post('/contact', checkConnection, async (req, res) => {
  try {
    const { to, contactName, contactPhone, quotedMessageId } = req.body;

    if (!to || !contactName || !contactPhone) {
      return res.status(400).json({
        success: false,
        error:   '`to`, `contactName`, and `contactPhone` are required.',
      });
    }

    const jid   = normalizeJid(to);
    const phone = String(contactPhone).replace(/^\+/, '');
    const vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${contactName}`,
      `TEL;type=CELL;type=VOICE;waid=${phone}:+${phone}`,
      'END:VCARD',
    ].join('\n');

    const result = await getSock().sendMessage(jid, {
      contacts: {
        displayName: contactName,
        contacts:    [{ vcard }],
      },
    }, quotedOption(jid, quotedMessageId));

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/poll
//  options: array of strings (2–12 items)
//  multiSelect: boolean (default false)
// ════════════════════════════════════════════════════════════
router.post('/poll', checkConnection, async (req, res) => {
  try {
    const { to, question, options: opts, multiSelect = false } = req.body;

    if (!to || !question || !Array.isArray(opts) || opts.length < 2) {
      return res.status(400).json({
        success: false,
        error:   '`to`, `question`, and `options` (array, min 2) are required.',
      });
    }
    if (opts.length > 12) {
      return res.status(400).json({ success: false, error: 'Maximum 12 poll options allowed.' });
    }

    const jid    = normalizeJid(to);
    const result = await getSock().sendMessage(jid, {
      poll: {
        name:            question,
        values:          opts.map(String),
        selectableCount: multiSelect ? opts.length : 1,
      },
    });

    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/typing
//  Shows "typing…" indicator in the chat for `duration` ms (max 10 s).
// ════════════════════════════════════════════════════════════
router.post('/typing', checkConnection, async (req, res) => {
  try {
    const { to, duration = 3000 } = req.body;
    if (!to) return res.status(400).json({ success: false, error: '`to` is required.' });

    const jid = normalizeJid(to);
    const ms  = Math.min(parseInt(duration, 10) || 3000, 10_000);

    await getSock().sendPresenceUpdate('composing', jid);
    setTimeout(() => getSock()?.sendPresenceUpdate('paused', jid), ms);

    res.json({ success: true, duration: ms });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  POST /send/read
//  Mark a specific message as read (sends blue ticks).
// ════════════════════════════════════════════════════════════
router.post('/read', checkConnection, async (req, res) => {
  try {
    const { chatId, messageId, participant = '' } = req.body;
    if (!chatId || !messageId) {
      return res.status(400).json({ success: false, error: '`chatId` and `messageId` are required.' });
    }

    const jid = normalizeJid(chatId);
    await getSock().readMessages([{ remoteJid: jid, id: messageId, fromMe: false, participant }]);

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
