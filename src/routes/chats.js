'use strict';

// Mounted at /chats (API key) and /sessions/:name/chats (dashboard).
const router = require('express').Router({ mergeParams: true });
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { getAllChats, getChat, getMessages } = require('../store');
const { route }            = require('../http');
const safety               = require('../safety');
const V                    = require('../validate');

// Chat changes are blocked during a protected pause. Read receipts are only
// ever sent because a caller asked for them here.

router.get('/', checkConnection, route('GET /chats', async (req, res) => {
  const limit  = V.int(req.query.limit,  'limit',  { min: 1, max: 200, def: 50 });
  const offset = V.int(req.query.offset, 'offset', { min: 0, max: 1_000_000, def: 0 });
  const all = getAllChats(req.connId);
  const page = all.slice(offset, offset + limit);
  res.json({ success: true, total: all.length, returned: page.length, chats: page });
}));

router.get('/:chatId', checkConnection, route('GET /chats/:chatId', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const chat = getChat(jid, req.connId);
  if (!chat) return res.status(404).json({ success: false, error: 'Chat not found in local store.' });
  res.json({ success: true, chat: { jid, ...chat } });
}));

router.get('/:chatId/messages', checkConnection, route('GET /chats/:chatId/messages', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const limit = V.int(req.query.limit, 'limit', { min: 1, max: 100, def: 20 });
  const messages = getMessages(jid, limit, req.connId);
  res.json({ success: true, chatId: jid, returned: messages.length, messages });
}));

router.post('/:chatId/read', checkConnection, route('POST /chats/:chatId/read', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const b = V.bodyOf(req);
  const messageId = V.messageId(b.messageId);
  const participant = b.participant === undefined || b.participant === '' ? '' : V.jid(b.participant, 'participant');
  safety.guard(req.connId);
  await getSock(req.connId).explicit.readMessages([{ remoteJid: jid, id: messageId, fromMe: false, participant }]);
  res.json({ success: true });
}));

router.put('/:chatId/archive', checkConnection, route('PUT /chats/:chatId/archive', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const archive = V.bool(V.bodyOf(req).archive, 'archive', true);
  safety.guard(req.connId);
  await getSock(req.connId).chatModify({ archive }, jid);
  res.json({ success: true, jid, archived: archive });
}));

router.put('/:chatId/mute', checkConnection, route('PUT /chats/:chatId/mute', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const b = V.bodyOf(req);
  const mute = V.bool(b.mute, 'mute', true);
  const year = 365 * 24 * 60 * 60 * 1000;
  const muteEndTime = mute
    ? V.int(b.muteEndTime, 'muteEndTime', { min: Date.now(), max: Date.now() + year, def: Date.now() + 8 * 60 * 60 * 1000 })
    : 0;
  safety.guard(req.connId);
  await getSock(req.connId).chatModify({ mute: muteEndTime }, jid);
  res.json({ success: true, jid, muted: mute, muteEndTime });
}));

router.put('/:chatId/pin', checkConnection, route('PUT /chats/:chatId/pin', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  const pin = V.bool(V.bodyOf(req).pin, 'pin', true);
  safety.guard(req.connId);
  await getSock(req.connId).chatModify({ pin }, jid);
  res.json({ success: true, jid, pinned: pin });
}));

router.delete('/:chatId', checkConnection, route('DELETE /chats/:chatId', async (req, res) => {
  const jid = V.jid(req.params.chatId, 'chatId');
  safety.guard(req.connId);
  await getSock(req.connId).chatModify({ delete: true }, jid);
  res.json({ success: true, jid, deleted: true });
}));

module.exports = router;
