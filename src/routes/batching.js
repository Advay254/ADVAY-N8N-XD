'use strict';

// Message batching, per connection. Mounted at /batching (connection API key)
// and /sessions/:name/batching (dashboard login).
//
//   GET /batching/settings   the connection's settings and the hard ceilings
//   PUT /batching/settings   change settings (strict validation, ceilings enforced here)
//
// Off for every connection until it is switched on here.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const connectionsDb = require('../db/connections');
const batching      = require('../batching');
const S             = require('../batching/settings');
const { requireDb } = require('../middleware');

router.get('/settings', route('GET /batching/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  res.json({ success: true, settings: S.normalize(row && row.batching), ceilings: S.ceilings() });
}));

router.put('/settings', requireDb, route('PUT /batching/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  const next = await batching.updateSettings(row, V, req.body);
  res.json({ success: true, settings: S.normalize(next), ceilings: S.ceilings() });
}));

module.exports = router;
