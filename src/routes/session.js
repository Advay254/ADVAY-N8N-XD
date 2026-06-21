'use strict';

/**
 * GET  /health          Public — uptime monitor / Render health check
 * GET  /session         Auth — full session + system info
 * POST /session/logout  Auth — graceful WhatsApp logout + session wipe
 * POST /session/save    Auth — manually flush store to disk
 */

const router = require('express').Router();
const path   = require('path');
const os     = require('os');
const fs     = require('fs-extra');

const { getConnectionStatus } = require('../connection');
const { authMiddleware }      = require('../middleware');
const { saveStore }           = require('../store');
const { formatUptime }        = require('../utils');

const START_TIME   = Date.now();
const SESSION_DIR  = path.join(__dirname, '../../session');

// ─── GET /health  (no auth — safe for Render / uptime monitors) ───────
router.get('/health', (req, res) => {
  const { status } = getConnectionStatus();
  const uptimeSec  = Math.floor((Date.now() - START_TIME) / 1000);

  res.json({
    success:     true,
    service:     'ADVIX-MD',
    status,
    uptime:      uptimeSec,
    uptimeHuman: formatUptime(uptimeSec),
    timestamp:   new Date().toISOString(),
  });
});

// ─── GET /session  (auth required) ───────────────────────────────────
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user, qr } = getConnectionStatus();
    const uptimeSec            = Math.floor((Date.now() - START_TIME) / 1000);
    const mem                  = process.memoryUsage();

    res.json({
      success: true,
      session: {
        status,
        user,
        // Don't expose raw QR string — just flag that one is waiting
        qrPending: !!qr,
        uptime:      uptimeSec,
        uptimeHuman: formatUptime(uptimeSec),
        memory: {
          rss:       `${Math.round(mem.rss       / 1024 / 1024)} MB`,
          heapUsed:  `${Math.round(mem.heapUsed  / 1024 / 1024)} MB`,
          heapTotal: `${Math.round(mem.heapTotal / 1024 / 1024)} MB`,
        },
        node:     process.version,
        platform: os.platform(),
      },
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /session/logout  (auth required) ────────────────────────────
// Logs out from WhatsApp and wipes local session files.
// After this the SESSION_ID env var will re-seed on next restart.
router.post('/session/logout', authMiddleware, async (req, res) => {
  try {
    const { getSock } = require('../connection');
    const sock = getSock();

    if (sock) {
      await sock.logout().catch(() => null); // best-effort
    }

    // Wipe session directory so SESSION_ID re-seeds cleanly on restart
    await fs.emptyDir(SESSION_DIR);

    res.json({
      success: true,
      message: 'Logged out. Session files cleared. Restart the service to reconnect.',
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /session/save  (auth required) ─────────────────────────────
// Manually flush the in-memory contact/chat store to data/store.json
router.post('/session/save', authMiddleware, (req, res) => {
  try {
    saveStore();
    res.json({ success: true, message: 'Store flushed to disk.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
