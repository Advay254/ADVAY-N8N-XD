'use strict';

// Global settings (admin dashboard login only; a connection API key can never
// reach these routes).
//
//   GET /settings   current values, allowed ranges, the fixed media retention,
//                   and the notices the dashboard shows (database state, weak
//                   admin password, encryption key problem)
//   PUT /settings   change maxConnections, maxMediaMb, webhookRetries
const router  = require('express').Router();
const db      = require('../db/pool');
const { requireAdmin, requireDb } = require('../middleware');
const { route } = require('../http');
const { isPasswordWeak } = require('../adminAuth');
const globalSettings = require('../globalSettings');
const connectionsDb  = require('../db/connections');
const V = require('../validate');

globalSettings.start();

function body() {
  const database = db.publicState();
  return {
    success: true,
    settings: globalSettings.current(),
    ranges: globalSettings.RANGES,
    fixed: { mediaKeepMinutes: globalSettings.MEDIA_KEEP_MINUTES },
    notices: {
      database,
      weakAdminPassword: isPasswordWeak(),
      encryptionKeyProblem: !!(database.reason && /ENCRYPTION_KEY/.test(database.reason)),
    },
  };
}

router.get('/', requireAdmin, route('GET /settings', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(body());
}));

router.put('/', requireAdmin, requireDb, route('PUT /settings', async (req, res) => {
  const next = globalSettings.validate(V, req.body);
  await globalSettings.save(next);
  connectionsDb.invalidateRegistry();
  res.json(body());
}));

module.exports = router;
