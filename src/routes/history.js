'use strict';

// Chat history, per connection. Mounted at /history (connection API key) and
// /sessions/:name/history (dashboard login). The connection always comes from
// the key or the session name, never from the request.
//
//   GET    /history?chat=...&limit=...   the last messages of one personal chat (oldest first)
//   DELETE /history?chat=...             remove the stored history of one chat
//   DELETE /history                      remove all stored history of the connection
//   GET    /history/settings             switch, hard limits and what is stored now
//   PUT    /history/settings             { enabled }
//
// Off for every connection until it is switched on. Reading is a database read
// and does not count against the safety engine's limits.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const connectionsDb = require('../db/connections');
const history   = require('../history');
const S         = require('../history/settings');
const { requireDb } = require('../middleware');
const { HISTORY: H } = require('../safety/constants');

const rowOf = (req) => connectionsDb.peek(req.connId) || req.connection;

// "chat" may arrive as a query value or, for DELETE clients that send a body, in the body.
function chatParam(req) {
  const q = req.query && req.query.chat;
  const b = req.body && typeof req.body === 'object' ? req.body.chat : undefined;
  const v = q !== undefined ? q : b;
  return v === undefined || v === '' ? undefined : v;
}

router.get('/settings', route('GET /history/settings', async (req, res) => {
  const row = rowOf(req);
  res.json({ success: true, settings: S.normalize(row && row.chatHistory), ceilings: S.ceilings(), stored: await history.stats(req.connId) });
}));

router.put('/settings', requireDb, route('PUT /history/settings', async (req, res) => {
  const next = await history.updateSettings(rowOf(req), V, req.body);
  res.json({ success: true, settings: S.normalize(next), ceilings: S.ceilings(), stored: await history.stats(req.connId) });
}));

router.get('/', requireDb, route('GET /history', async (req, res) => {
  const chat = V.jid(req.query && req.query.chat, 'chat');
  const limit = V.int(req.query && req.query.limit, 'limit', { min: 1, max: H.maxPerChat, def: H.maxPerChat });
  const out = await history.read(req.connId, chat, limit);
  res.status(out.status).json(out.body);
}));

router.delete('/', requireDb, route('DELETE /history', async (req, res) => {
  const raw = chatParam(req);
  if (raw === undefined) {
    const r = await history.clearAll(req.connId);
    return res.json({ success: true, scope: 'all', removed: r.removed });
  }
  const chat = V.jid(raw, 'chat');
  const r = await history.clearChat(req.connId, chat);
  if (r.error) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, scope: 'chat', chat: r.chat, removed: r.removed });
}));

module.exports = router;
