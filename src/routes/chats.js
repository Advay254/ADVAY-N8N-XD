'use strict';

// [PATCH] mergeParams:true — mounted at both /chats (default) and
// /sessions/:name/chats (any named session).
const router = require('express').Router({ mergeParams: true });
const { getSock }                         = require('../connection');
const { checkConnection, resolveSession } = require('../middleware'); // [PATCH]
const { normalizeJid }    = require('../utils');
const { getAllChats, getChat, getMessages } = require('../store');

router.use(resolveSession); // [PATCH]

router.get('/', checkConnection, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit  || '50',  10), 200);
    const offset = parseInt(req.query.offset || '0', 10);
    const all    = getAllChats(req.sessionName);
    res.json({ success: true, total: all.length, returned: Math.min(limit, all.length - offset), chats: all.slice(offset, offset + limit) });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:chatId', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeJid(decodeURIComponent(req.params.chatId));
    const chat = getChat(jid, req.sessionName);
    if (!chat) return res.status(404).json({ success: false, error: 'Chat not found in local store.' });
    res.json({ success: true, chat: { jid, ...chat } });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:chatId/messages', checkConnection, async (req, res) => {
  try {
    const jid      = normalizeJid(decodeURIComponent(req.params.chatId));
    const limit    = Math.min(parseInt(req.query.limit || '20', 10), 100);
    const messages = getMessages(jid, limit, req.sessionName);
    res.json({ success: true, chatId: jid, returned: messages.length, messages });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/:chatId/read', checkConnection, async (req, res) => {
  try {
    const jid       = normalizeJid(decodeURIComponent(req.params.chatId));
    const { messageId, participant = '' } = req.body;
    if (!messageId) return res.status(400).json({ success: false, error: '`messageId` is required.' });
    await getSock(req.sessionName).readMessages([{ remoteJid: jid, id: messageId, fromMe: false, participant }]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:chatId/archive', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeJid(decodeURIComponent(req.params.chatId));
    const archive = req.body.archive !== false;
    await getSock(req.sessionName).chatModify({ archive }, jid);
    res.json({ success: true, jid, archived: archive });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:chatId/mute', checkConnection, async (req, res) => {
  try {
    const jid         = normalizeJid(decodeURIComponent(req.params.chatId));
    const mute        = req.body.mute !== false;
    const muteEndTime = mute ? (parseInt(req.body.muteEndTime, 10) || Date.now() + 8 * 60 * 60 * 1000) : 0;
    await getSock(req.sessionName).chatModify({ mute: muteEndTime }, jid);
    res.json({ success: true, jid, muted: mute, muteEndTime });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:chatId/pin', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.chatId));
    const pin = req.body.pin !== false;
    await getSock(req.sessionName).chatModify({ pin }, jid);
    res.json({ success: true, jid, pinned: pin });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.delete('/:chatId', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.chatId));
    await getSock(req.sessionName).chatModify({ delete: true }, jid);
    res.json({ success: true, jid, deleted: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
