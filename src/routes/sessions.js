'use strict';

// Connection management (admin dashboard login only). A connection API key
// can never reach these routes.
//
//   GET    /sessions                       list connections
//   POST   /sessions                       create (returns key and signing secret ONCE)
//   PUT    /sessions/:name                 change webhook URL / settings
//   POST   /sessions/:name/rotate-key      new API key (shown once)
//   POST   /sessions/:name/rotate-secret   new webhook signing secret (shown once)
//   DELETE /sessions/:name                 remove the connection
//
// Pairing and all WhatsApp actions live under /sessions/:name/<module>.

const router  = require('express').Router();
const setting = require('../../setting');
const db      = require('../db/pool');
const { requireAdmin, requireDb } = require('../middleware');
const connectionsDb = require('../db/connections');
const { getAllLiveStatuses, removeConnection } = require('../connection');

const guard = [requireAdmin, requireDb];

function view(row, live) {
  const l = live[row.id] || { status: 'disconnected', user: null };
  return { ...connectionsDb.publicView(row), status: l.status, user: l.user };
}

async function findByName(req, res) {
  const name = connectionsDb.normalizeName(req.params.name);
  const rows = await connectionsDb.listConnections();
  const row = rows.find(r => r.name === name);
  if (!row) res.status(404).json({ success: false, error: `No connection named "${name}".` });
  return row || null;
}

function fail(res, e) {
  if (e && e.statusCode && e.statusCode < 500) return res.status(e.statusCode).json({ success: false, error: e.message });
  return res.status(500).json({ success: false, error: 'Request failed. Check the server logs.' });
}

router.get('/', guard, async (req, res) => {
  try {
    const rows = await connectionsDb.listConnections();
    const live = getAllLiveStatuses();
    res.json({
      success: true,
      maxConnections: setting.MAX_CONNECTIONS,
      eventTypes: connectionsDb.EVENT_TYPES,
      noisyEvents: connectionsDb.NOISY_EVENTS,
      database: db.publicState(),
      connections: rows.map(r => view(r, live)),
    });
  } catch (e) { fail(res, e); }
});

router.post('/', guard, async (req, res) => {
  try {
    const name = connectionsDb.normalizeName(req.body.name);
    if (!connectionsDb.isValidName(name)) {
      return res.status(400).json({ success: false, error: 'Name must be 2 to 32 characters: lowercase letters, numbers, hyphens and underscores, starting with a letter or number.' });
    }
    const url = connectionsDb.validateWebhookUrl(req.body.webhookUrl);
    if (!url.ok) return res.status(400).json({ success: false, error: url.error });

    const created = await connectionsDb.createConnection({ name, webhookUrl: url.value, settings: req.body.settings });
    res.json({
      success: true,
      connection: view(created.connection, {}),
      apiKey: created.apiKey,
      webhookSecret: created.signingSecret,
      note: 'The API key and webhook signing secret are shown only once. Store them now.',
    });
  } catch (e) { fail(res, e); }
});

router.put('/:name', guard, async (req, res) => {
  try {
    const row = await findByName(req, res);
    if (!row) return;
    let webhookUrl;
    if (req.body.webhookUrl !== undefined) {
      const url = connectionsDb.validateWebhookUrl(req.body.webhookUrl);
      if (!url.ok) return res.status(400).json({ success: false, error: url.error });
      webhookUrl = url.value;
    }
    const updated = await connectionsDb.updateConnection(row.id, { webhookUrl, settings: req.body.settings });
    res.json({ success: true, connection: view(updated, getAllLiveStatuses()) });
  } catch (e) { fail(res, e); }
});

router.post('/:name/rotate-key', guard, async (req, res) => {
  try {
    const row = await findByName(req, res);
    if (!row) return;
    const apiKey = await connectionsDb.rotateApiKey(row.id);
    res.json({ success: true, apiKey, note: 'Shown only once. The previous key no longer works.' });
  } catch (e) { fail(res, e); }
});

router.post('/:name/rotate-secret', guard, async (req, res) => {
  try {
    const row = await findByName(req, res);
    if (!row) return;
    const webhookSecret = await connectionsDb.rotateWebhookSecret(row.id);
    res.json({ success: true, webhookSecret, note: 'Shown only once. Update your receiver now; deliveries are signed with the new secret immediately.' });
  } catch (e) { fail(res, e); }
});

router.delete('/:name', guard, async (req, res) => {
  try {
    const row = await findByName(req, res);
    if (!row) return;
    await removeConnection(row.id);
    await connectionsDb.deleteConnection(row.id);
    res.json({ success: true });
  } catch (e) { fail(res, e); }
});

module.exports = router;
