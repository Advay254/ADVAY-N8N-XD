'use strict';

// Human takeover, per connection. Mounted at /takeover (connection API key) and
// /sessions/:name/takeover (dashboard login).
//
//   GET  /takeover/settings   the connection's settings (including the human-only list) and the hard ceilings
//   PUT  /takeover/settings   change settings (strict validation, ceilings enforced here)
//   GET  /takeover/paused     chats paused now, with their end times
//   POST /takeover/pause      pause one chat: { chatId, minutes? }
//   POST /takeover/resume     resume one chat: { chatId }
//
// Off for every connection until it is switched on here.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const jids      = require('../jids');
const connectionsDb = require('../db/connections');
const takeover      = require('../takeover');
const S             = require('../takeover/settings');
const { requireDb } = require('../middleware');
const { TAKEOVER: T } = require('../safety/constants');

function individual(value) {
  const j = V.jid(value, 'chatId');
  if (!jids.isIndividual(jids.bare(j))) throw new V.ValidationError('`chatId` must be a person, not a group or broadcast.');
  return jids.bare(j);
}

router.get('/settings', route('GET /takeover/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  res.json({ success: true, settings: S.normalize(row && row.takeover), ceilings: S.ceilings() });
}));

router.put('/settings', requireDb, route('PUT /takeover/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  const next = await takeover.updateSettings(row, V, req.body);
  res.json({ success: true, settings: S.normalize(next), ceilings: S.ceilings() });
}));

router.get('/paused', route('GET /takeover/paused', async (req, res) => {
  const chats = takeover.list(req.connId);
  res.json({ success: true, enabled: takeover.isOn(req.connId), returned: chats.length, chats });
}));

router.post('/pause', route('POST /takeover/pause', async (req, res) => {
  const b = V.bodyOf(req);
  const chat = individual(b.chatId);
  if (!takeover.isOn(req.connId)) {
    return res.status(409).json({ success: false, error: 'Human takeover is switched off for this connection. Switch it on first.' });
  }
  const minutes = V.int(b.minutes, 'minutes', { min: T.pauseMinMin, max: T.pauseMaxMin, def: takeover.settingsOf(req.connId).pauseMinutes });
  const r = takeover.startPause(req.connId, chat, { minutes, reason: 'manual' });
  res.json({ success: true, started: r.started, chat: takeover.describePause(req.connId, r.pause) });
}));

router.post('/resume', route('POST /takeover/resume', async (req, res) => {
  const b = V.bodyOf(req);
  const chat = individual(b.chatId);
  res.json({ success: true, resumed: takeover.resume(req.connId, chat, 'manual') });
}));

module.exports = router;
