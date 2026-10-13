'use strict';

// Automatic status viewing and liking, per connection. Mounted at /autostatus
// (connection API key) and /sessions/:name/autostatus (dashboard login).
//
//   GET /autostatus/settings   the connection's settings and the hard ceilings
//   PUT /autostatus/settings   change settings (strict validation, ceilings enforced here)
//   GET /autostatus/summary    active or not and why, counts for today, pending, next action
//   GET /autostatus/recent     recent automatic actions, newest first (bounded)
//
// The feature is OFF for every connection until it is switched on here.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const connectionsDb = require('../db/connections');
const autostatus    = require('../autostatus');
const S             = require('../autostatus/settings');
const { requireDb } = require('../middleware');

function view(row) {
  return { ...S.normalize(row && row.autoStatus) };
}

router.get('/settings', route('GET /autostatus/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  res.json({ success: true, settings: view(row), ceilings: S.ceilings() });
}));

router.put('/settings', requireDb, route('PUT /autostatus/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  const next = await autostatus.updateSettings(row, V, req.body);
  const summary = await autostatus.summary(req.connId);
  res.json({ success: true, settings: S.normalize(next), ceilings: S.ceilings(), summary });
}));

router.get('/summary', route('GET /autostatus/summary', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  const summary = await autostatus.summary(req.connId);
  res.json({ success: true, settings: view(row), ceilings: S.ceilings(), ...summary });
}));

router.get('/recent', route('GET /autostatus/recent', async (req, res) => {
  const limit = V.int(req.query.limit, 'limit', { min: 1, max: 200, def: 50 });
  const items = await autostatus.recent(req.connId, limit);
  res.json({ success: true, returned: items.length, actions: items });
}));

module.exports = router;
