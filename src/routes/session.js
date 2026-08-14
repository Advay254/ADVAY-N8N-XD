'use strict';

const router = require('express').Router();
const os     = require('os');
const fs     = require('fs-extra');
const path   = require('path');

const { getConnectionStatus }         = require('../connection');
const { requireAdminOrApiKey }        = require('../middleware'); // [PATCH]
const { saveStore }                   = require('../store');
const { formatUptime }                = require('../utils');
const { pool, isDbEnabled }           = require('../db/pool'); // [PATCH]
const setting                         = require('../../setting'); // [PATCH]

const START_TIME  = Date.now();
const SESSION_DIR = path.join(__dirname, '../../session');

router.get('/health', (req, res) => {
  const { status } = getConnectionStatus();
  const uptimeSec  = Math.floor((Date.now() - START_TIME) / 1000);
  res.json({ success: true, service: 'ADVIX-MD', status, uptime: uptimeSec, uptimeHuman: formatUptime(uptimeSec), timestamp: new Date().toISOString() });
});

router.get('/session', requireAdminOrApiKey, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();
    const uptimeSec        = Math.floor((Date.now() - START_TIME) / 1000);
    const mem              = process.memoryUsage();
    res.json({
      success: true,
      session: {
        status, user, uptime: uptimeSec, uptimeHuman: formatUptime(uptimeSec),
        memory: { rss: `${Math.round(mem.rss/1024/1024)} MB`, heapUsed: `${Math.round(mem.heapUsed/1024/1024)} MB` },
        node: process.version, platform: os.platform(),
        // [PATCH] Safe, non-secret config flags for the dashboard Settings tab.
        // Deliberately excludes API_KEY, ADMIN_PASSWORD, DATABASE_URL, SESSION_ID, etc.
        config: {
          botName:           setting.BOT_NAME,
          baseUrl:           setting.BASE_URL,
          ownerNumber:       setting.OWNER_NUMBER || null,
          maxSessions:       setting.MAX_SESSIONS, // [PATCH]
          webhookConfigured: !!setting.WEBHOOK_URL,
          databaseEnabled:   isDbEnabled(),
        },
      },
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/session/logout', requireAdminOrApiKey, async (req, res) => {
  try {
    const { getSock } = require('../connection');
    const sock = getSock();
    if (sock) await sock.logout().catch(() => null);
    if (isDbEnabled()) {
      // [PATCH] Scoped to 'default' only — this previously wiped the ENTIRE
      // wa_auth_state table, which would have destroyed every other
      // session's credentials too. This route only ever means "default"
      // (it's mounted unscoped), so it must only ever touch 'default'.
      await pool.query('DELETE FROM wa_auth_state WHERE session_name = $1', ['default']);
    } else {
      await fs.emptyDir(SESSION_DIR);
    }
    res.json({ success: true, message: 'Logged out. Session cleared. Restart to reconnect.' });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/session/save', requireAdminOrApiKey, (req, res) => {
  try { saveStore(); res.json({ success: true, message: 'Store flushed to disk.' }); }
  catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
