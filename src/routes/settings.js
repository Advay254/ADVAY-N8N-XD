'use strict';

// Global settings (admin dashboard login only; a connection API key can never
// reach these routes).
//
//   GET /settings   current values, allowed ranges, the fixed media retention,
//                   and the notices the dashboard shows (database state, weak
//                   admin password, encryption key problem)
//   PUT /settings   change maxConnections, maxMediaMb, webhookRetries
//   GET /settings/retention   read-only list of everything stored and its maximum age
//   GET /settings/safety-limits   the built-in safety limits (same content as
//                   GET /safety/limits, but needs no connection), for the Safety guide
const router  = require('express').Router();
const db      = require('../db/pool');
const { requireAdmin, requireDb } = require('../middleware');
const { route } = require('../http');
const { isPasswordWeak } = require('../adminAuth');
const globalSettings = require('../globalSettings');
const connectionsDb  = require('../db/connections');
const V = require('../validate');
const safety = require('../safety');

globalSettings.start();

// S3 storage settings (v1.6.0), admin login only.
router.use('/s3', requireAdmin, require('./s3'));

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

// What is stored and for how long: read-only, admin login only.
router.get('/retention', requireAdmin, route('GET /settings/retention', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, ...require('../retention').inventory() });
}));

router.get('/safety-limits', requireAdmin, route('GET /settings/safety-limits', async (req, res) => {
  res.json({ success: true, ...safety.describeConstants() });
}));

module.exports = router;
