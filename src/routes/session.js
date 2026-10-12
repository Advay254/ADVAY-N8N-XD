'use strict';

const express = require('express');
const os      = require('os');

const { getConnectionStatus, getRuntimeInfo } = require('../connection');
const { formatUptime } = require('../utils');
const db      = require('../db/pool');
const connectionsDb = require('../db/connections');
const setting = require('../../setting');
const { fail } = require('../http');

const START_TIME = Date.now();

// ── Public: GET /health ───────────────────────────────────────────────
// Always answers 200 once the server is listening, whatever the database is
// doing. The database state is part of the body. Contains no connection names,
// numbers or secrets.
const healthRouter = express.Router();
healthRouter.get('/health', (req, res) => {
  const uptimeSec = Math.floor((Date.now() - START_TIME) / 1000);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({
    success: true,
    status: 'ok',
    uptime: uptimeSec,
    database: db.publicState(),
    timestamp: new Date().toISOString(),
  });
});

// ── GET /session, POST /session/logout ────────────────────────────────
// Act on the connection identified by the API key (or, from the dashboard,
// by /sessions/:name/session...). Mounted behind connectionAuth.
const sessionRouter = express.Router({ mergeParams: true });

sessionRouter.get('/', async (req, res) => {
  try {
    const c = req.connection;
    const row = (await connectionsDb.getConnection(c.id)) || c;
    const { status, user } = getConnectionStatus(c.id);
    const info = getRuntimeInfo(c.id);
    const uptimeSec = Math.floor((Date.now() - START_TIME) / 1000);
    const mem = process.memoryUsage();
    res.json({
      success: true,
      session: {
        connection: { id: row.id, name: row.name },
        status, user,
        linkState: row.linkState,
        linkedAt: row.linkedAt,
        phoneNumber: row.phoneNumber,
        lastError: info.lastError,
        uptime: uptimeSec, uptimeHuman: formatUptime(uptimeSec),
        memory: { rss: `${Math.round(mem.rss / 1024 / 1024)} MB`, heapUsed: `${Math.round(mem.heapUsed / 1024 / 1024)} MB` },
        node: process.version, platform: os.platform(),
        config: {
          baseUrl: setting.BASE_URL,
          maxConnections: setting.MAX_CONNECTIONS,
          webhookConfigured: !!row.webhookUrl,
          databaseState: db.publicState().state,
        },
      },
    });
  } catch (e) { fail(res, e, 'GET /session'); }
});

// Unlinks the device from WhatsApp. Credentials are not deleted here; the
// pairing flow clears them when this connection is linked again.
sessionRouter.post('/logout', async (req, res) => {
  try {
    const { logoutConnection } = require('../connection');
    await logoutConnection(req.connId);
    res.json({ success: true, message: 'Logged out. The connection is unlinked; link it again from the dashboard.' });
  } catch (e) { fail(res, e, 'POST /session/logout'); }
});

// Reconnects a connection that stopped on purpose (for example because another
// session of the same account replaced it). Refused after a logout or while
// WhatsApp forbids the connection.
sessionRouter.post('/reconnect', async (req, res) => {
  try {
    const { requestReconnect } = require('../connection');
    requestReconnect(req.connId);
    res.json({ success: true, message: 'Reconnecting.' });
  } catch (e) { fail(res, e, 'POST /session/reconnect'); }
});

module.exports = { healthRouter, sessionRouter };
