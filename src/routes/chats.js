'use strict';

/**
 * GET    /chats
 * GET    /chats/:chatId
 * GET    /chats/:chatId/messages
 * POST   /chats/:chatId/read
 * PUT    /chats/:chatId/archive
 * PUT    /chats/:chatId/mute
 * PUT    /chats/:chatId/pin
 * DELETE /chats/:chatId
 */

const router = require('express').Router();

const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { normalizeJid }     = require('../utils');
const { getAllChats, getChat, getMessages } = require('../store');

// ─── GET /chats ───────────────────────────────────────────────────────
router.get('/', checkConnection, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit  || '50',  10), 200);
    const offset = parseInt(req.query.offset || '0', 10);

    const all    = getAllChats();
    const slice  = all.slice(offset, offset + limit);

    res.json({ success: true, total: all.length, returned: slice.length, chats: slice });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /chats/:chatId ───────────────────────────────────────────────
router.get('/:chatId', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeJid(decodeURIComponent(req.params.chatId));
    const chat = getChat(jid);

    if (!chat) {
      return res.status(404).json({ success: false, error: 'Chat not found in local store.' });
    }

    res.json({ success: true, chat: { jid, ...chat } });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /chats/:chatId/messages ──────────────────────────────────────
router.get('/:chatId/messages', checkConnection, async (req, res) => {
  try {
    const jid   = normalizeJid(decodeURIComponent(req.params.chatId));
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 100);

    const messages = getMessages(jid, limit);
    res.json({ success: true, chatId: jid, returned: messages.length, messages });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /chats/:chatId/read ─────────────────────────────────────────
router.post('/:chatId/read', checkConnection, async (req, res) => {
  try {
    const jid       = normalizeJid(decodeURIComponent(req.params.chatId));
    const { messageId, participant = '' } = req.body;

    if (!messageId) {
      return res.status(400).json({ success: false, error: '`messageId` is required.' });
    }

    await getSock().readMessages([{ remoteJid: jid, id: messageId, fromMe: false, participant }]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /chats/:chatId/archive ───────────────────────────────────────
router.put('/:chatId/archive', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeJid(decodeURIComponent(req.params.chatId));
    const archive = req.body.archive !== false; // default true

    await getSock().chatModify({ archive }, jid);
    res.json({ success: true, jid, archived: archive });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /chats/:chatId/mute ──────────────────────────────────────────
// muteEndTime: Unix timestamp in ms. Omit to mute for 8 hours.
router.put('/:chatId/mute', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeJid(decodeURIComponent(req.params.chatId));
    const mute = req.body.mute !== false;  // default true

    // 0 = unmute; future timestamp = mute until that time
    const muteEndTime = mute
      ? (parseInt(req.body.muteEndTime, 10) || Date.now() + 8 * 60 * 60 * 1000)
      : 0;

    await getSock().chatModify({ mute: muteEndTime }, jid);
    res.json({ success: true, jid, muted: mute, muteEndTime });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /chats/:chatId/pin ───────────────────────────────────────────
router.put('/:chatId/pin', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.chatId));
    const pin = req.body.pin !== false;   // default true

    await getSock().chatModify({ pin }, jid);
    res.json({ success: true, jid, pinned: pin });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── DELETE /chats/:chatId ────────────────────────────────────────────
router.delete('/:chatId', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.chatId));
    await getSock().chatModify({ delete: true }, jid);
    res.json({ success: true, jid, deleted: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
