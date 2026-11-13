'use strict';

// Connection management (admin dashboard login only). A connection API key
// can never reach these routes.
//
//   GET    /sessions                       list connections
//   POST   /sessions                       create (returns key and signing secret ONCE)
//   PUT    /sessions/:name                 change webhook URL / settings / extra webhooks
//   POST   /sessions/:name/rotate-key      new API key (shown once)
//   POST   /sessions/:name/rotate-secret   new webhook signing secret (shown once)
//   GET    /sessions/:name/deliveries      recent webhook delivery attempts (no bodies)
//   POST   /sessions/:name/webhook-test    send one signed test event now ({ webhook: "<id>" } for an extra one)
//   DELETE /sessions/:name                 remove the connection
//
// Webhooks (v1.6.3): a connection has up to 3. The first is `webhookUrl` with `settings.events`.
// The others are `webhooks`: [{ id?, url, events: [...] }], at most 2, each with its own event list.
// Sending `webhooks` replaces the whole list of extra webhooks; an empty list removes them.
//
// Pairing and all WhatsApp actions live under /sessions/:name/<module>.

const router  = require('express').Router();
const setting = require('../../setting');
const db      = require('../db/pool');
const { requireAdmin, requireDb } = require('../middleware');
const connectionsDb = require('../db/connections');
const extra   = require('../webhooks');
const { getAllLiveStatuses, removeConnection } = require('../connection');
const { checkUrl } = require('../safeFetch');
const { route }    = require('../http');
const V = require('../validate');
const C = require('../safety/constants');

const guard = [requireAdmin, requireDb];

function view(row, live) {
  const l = live[row.id] || { status: 'disconnected', user: null };
  return { ...connectionsDb.publicView(row), webhooks: extra.list(row.id), status: l.status, user: l.user };
}

async function findByName(req, res) {
  const name = connectionsDb.normalizeName(V.line(req.params.name, 'name', { max: 64 }));
  const rows = await connectionsDb.listConnections();
  const row = rows.find(r => r.name === name);
  if (!row) res.status(404).json({ success: false, error: `No connection named "${name}".` });
  return row || null;
}

// Webhook URLs are checked when saved, and again on every delivery. Empty
// clears the webhook.
async function webhookUrlFrom(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const raw = V.text(value, 'webhookUrl', { max: 2048, multiline: false });
  return checkUrl(raw);
}

// The extra webhooks. Strict, like settings: a bad address, an unknown event name, more than 2 entries or the
// same address twice is rejected instead of being adjusted. Returns undefined when not sent.
async function extraWebhooksFrom(value, primaryUrl) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new V.ValidationError('`webhooks` must be a list.');
  if (value.length > extra.MAX_EXTRA) {
    throw new V.ValidationError(`A connection can have at most ${extra.MAX_TOTAL} webhooks: the main one and ${extra.MAX_EXTRA} more.`);
  }
  const out = [];
  const seen = new Set(primaryUrl ? [primaryUrl] : []);
  for (let i = 0; i < value.length; i++) {
    const h = value[i];
    const n = `webhooks[${i}]`;
    if (!V.isPlainObject(h)) throw new V.ValidationError(`\`${n}\` must be an object.`);
    const raw = V.text(h.url, `${n}.url`, { max: 2048, multiline: false });
    const url = await checkUrl(raw);
    if (seen.has(url)) throw new V.ValidationError('Two webhooks cannot use the same address.');
    seen.add(url);
    const events = V.array(h.events === undefined ? [] : h.events, `${n}.events`, { min: 0, max: connectionsDb.EVENT_TYPES.length,
      item: (v, name) => V.oneOf(v, name, connectionsDb.EVENT_TYPES) });
    let id = null;
    if (h.id !== undefined && h.id !== null && h.id !== '') {
      if (typeof h.id !== 'string' || !extra.ID.test(h.id)) throw new V.ValidationError(`\`${n}.id\` is not valid.`);
      id = h.id;
    }
    out.push({ id, url, events });
  }
  return out;
}

// Strict: unknown event names and out-of-range numbers are rejected rather
// than silently adjusted.
function settingsFrom(value) {
  if (value === undefined) return undefined;
  if (!V.isPlainObject(value)) throw new V.ValidationError('`settings` must be an object.');
  const out = {};
  if (value.events !== undefined) {
    out.events = V.array(value.events, 'settings.events', { min: 0, max: connectionsDb.EVENT_TYPES.length,
      item: (v, n) => V.oneOf(v, n, connectionsDb.EVENT_TYPES) });
  }
  if (value.downloadMedia !== undefined) out.downloadMedia = V.bool(value.downloadMedia, 'settings.downloadMedia');
  if (value.maxMediaMb !== undefined) {
    out.maxMediaMb = V.int(value.maxMediaMb, 'settings.maxMediaMb', { min: 1, max: setting.HARD_MAX_MEDIA_MB });
  }
  if (value.limitScale !== undefined) {
    out.limitScale = V.float(value.limitScale, 'settings.limitScale', { min: 0.1, max: 1 });
  }
  if (value.webhookRetryMinutes !== undefined) {
    out.webhookRetryMinutes = V.int(value.webhookRetryMinutes, 'settings.webhookRetryMinutes', { min: 0, max: C.WEBHOOK.retryCeilingMs / 60_000 });
  }
  return out;
}

router.get('/', guard, route('GET /sessions', async (req, res) => {
  const rows = await connectionsDb.listConnections();
  const live = getAllLiveStatuses();
  res.json({
    success: true,
    maxConnections: setting.MAX_CONNECTIONS,
    eventTypes: connectionsDb.EVENT_TYPES,
    noisyEvents: connectionsDb.NOISY_EVENTS,
    limits: { maxMediaMbCeiling: setting.HARD_MAX_MEDIA_MB, maxMediaMbDefault: setting.DEFAULT_MAX_MEDIA_MB, limitScaleMin: 0.1, limitScaleMax: 1, webhookRetryMinutesMax: C.WEBHOOK.retryCeilingMs / 60_000, webhookRetryMinutesDefault: 5, maxWebhooks: extra.MAX_TOTAL },
    database: db.publicState(),
    connections: rows.map(r => view(r, live)),
  });
}));

router.post('/', guard, route('POST /sessions', async (req, res) => {
  const b = V.bodyOf(req);
  const name = connectionsDb.normalizeName(V.line(b.name, 'name', { max: 64 }));
  if (!connectionsDb.isValidName(name)) {
    throw new V.ValidationError('Name must be 2 to 32 characters: lowercase letters, numbers, hyphens and underscores, starting with a letter or number.');
  }
  const webhookUrl = await webhookUrlFrom(b.webhookUrl);
  const settings = settingsFrom(b.settings);
  const hooks = await extraWebhooksFrom(b.webhooks, webhookUrl);

  const created = await connectionsDb.createConnection({ name, webhookUrl, settings });
  if (hooks && hooks.length) await extra.set(created.connection.id, hooks);
  res.json({
    success: true,
    connection: view(created.connection, {}),
    apiKey: created.apiKey,
    webhookSecret: created.signingSecret,
    note: 'The API key and webhook signing secret are shown only once. Store them now.',
  });
}));

router.put('/:name', guard, route('PUT /sessions/:name', async (req, res) => {
  const row = await findByName(req, res);
  if (!row) return;
  const b = V.bodyOf(req);
  const webhookUrl = await webhookUrlFrom(b.webhookUrl);
  const settings = settingsFrom(b.settings);
  // The extra addresses are compared with the main address that will be in force after this save.
  const hooks = await extraWebhooksFrom(b.webhooks, webhookUrl === undefined ? row.webhookUrl : webhookUrl);
  const updated = (webhookUrl !== undefined || settings !== undefined)
    ? await connectionsDb.updateConnection(row.id, { webhookUrl, settings })
    : row;
  if (hooks !== undefined) {
    const before = extra.list(row.id).map(h => h.id);
    const stored = await extra.set(row.id, hooks);
    const kept = new Set(stored.map(h => h.id));
    const webhook = require('../webhook');
    for (const id of before) if (!kept.has(id)) webhook.dropHook(row.id, id);
  }
  res.json({ success: true, connection: view(updated, getAllLiveStatuses()) });
}));

router.post('/:name/rotate-key', guard, route('POST /sessions/:name/rotate-key', async (req, res) => {
  const row = await findByName(req, res);
  if (!row) return;
  const apiKey = await connectionsDb.rotateApiKey(row.id);
  res.json({ success: true, apiKey, note: 'Shown only once. The previous key no longer works.' });
}));

router.post('/:name/rotate-secret', guard, route('POST /sessions/:name/rotate-secret', async (req, res) => {
  const row = await findByName(req, res);
  if (!row) return;
  const webhookSecret = await connectionsDb.rotateWebhookSecret(row.id);
  res.json({ success: true, webhookSecret, note: 'Shown only once. Update your receiver now; deliveries are signed with the new secret immediately. All webhooks of this connection use it.' });
}));

router.post('/:name/webhook-test', guard, route('POST /sessions/:name/webhook-test', async (req, res) => {
  const row = await findByName(req, res);
  if (!row) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  let hookId = null;
  if (b.webhook !== undefined && b.webhook !== null && b.webhook !== '') {
    if (typeof b.webhook !== 'string' || !extra.list(row.id).some(h => h.id === b.webhook)) {
      throw new V.ValidationError('That webhook does not exist.');
    }
    hookId = b.webhook;
  }
  const result = await require('../webhook').sendTest(row.id, hookId);
  res.json({ success: true, result });
}));

router.delete('/:name', guard, route('DELETE /sessions/:name', async (req, res) => {
  const row = await findByName(req, res);
  if (!row) return;
  await removeConnection(row.id);
  await connectionsDb.deleteConnection(row.id);
  await extra.remove(row.id).catch(() => {});
  res.json({ success: true });
}));

module.exports = router;
