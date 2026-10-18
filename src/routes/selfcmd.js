'use strict';

// Self-chat commands, per connection. Mounted at /selfcmd (connection API key)
// and /sessions/:name/selfcmd (dashboard login).
//
//   GET /selfcmd/settings   the connection's settings, the ceilings and the command list
//   PUT /selfcmd/settings   change settings (strict validation; the marker rules are enforced here)
//
// Off for every connection until it is switched on here. The command list comes from
// the one registry in src/selfcmd/commands.js.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const connectionsDb = require('../db/connections');
const S         = require('../selfcmd/settings');
const commands  = require('../selfcmd/commands');
const { requireDb } = require('../middleware');

const view = (settings) => ({ success: true, settings: S.normalize(settings), ceilings: S.ceilings(), commands: commands.describe() });

router.get('/settings', route('GET /selfcmd/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  res.json(view(row && row.selfCommands));
}));

router.put('/settings', requireDb, route('PUT /selfcmd/settings', async (req, res) => {
  const row = connectionsDb.peek(req.connId) || req.connection;
  const next = S.validateUpdate(V, req.body, row && row.selfCommands);
  const saved = await connectionsDb.updateSelfCommands(req.connId, next);
  res.json(view(saved));
}));

module.exports = router;
