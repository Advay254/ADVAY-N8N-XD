'use strict';

// Mounted at /deliveries (API key) and /sessions/:name/deliveries (dashboard).
//
//   GET /deliveries?limit=   the last webhook delivery attempts for this
//                            connection, newest first. Memory only, at most 50
//                            entries and 25 hours. Never bodies, headers or
//                            secrets: only event type, delivery id, outcome,
//                            status or error class and attempt number.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const webhook   = require('../webhook');
const C         = require('../safety/constants');
const connectionsDb = require('../db/connections');

router.get('/', route('GET /deliveries', async (req, res) => {
  const limit = V.int(req.query.limit, 'limit', { min: 1, max: C.WEBHOOK.logMax, def: C.WEBHOOK.logMax });
  const row = connectionsDb.peek(req.connId) || req.connection;
  res.json({
    success: true,
    retryWindowMinutes: Math.round(webhook._internals.retryWindowMs(row) / 60_000),
    keptFor: 'Up to 50 entries, for at most 25 hours, in memory only. Message content is never stored here.',
    deliveries: webhook.deliveries(req.connId, limit),
    queue: webhook.stats(req.connId),
  });
}));

module.exports = router;
