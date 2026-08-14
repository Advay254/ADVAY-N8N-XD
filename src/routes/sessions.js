'use strict';

// [PATCH] New file — dashboard-facing CRUD for named WhatsApp sessions.
// Pairing itself still happens through pair.js (mounted at
// /sessions/:name/pair/*) — this file only manages the registry: which
// sessions exist, their webhook URLs, and removing them.

const router  = require('express').Router();
const setting = require('../../setting');
const { requireAdminOrApiKey } = require('../middleware');
const { isDbEnabled }          = require('../db/pool');
const { getAllLiveStatuses, getSock, connectToWhatsApp } = require('../connection');
const {
  DEFAULT_SESSION, isValidSessionName,
  listNamedSessions, getNamedSession, canCreateSession,
  createNamedSession, updateNamedSession, deleteNamedSession,
} = require('../db/sessions');

// ── GET /sessions — list default + every named session, live status merged
router.get('/', requireAdminOrApiKey, async (req, res) => {
  try {
    const live = getAllLiveStatuses();
    const out  = [{
      name: DEFAULT_SESSION,
      isDefault: true,
      webhookUrl: setting.WEBHOOK_URL || null,
      status: live[DEFAULT_SESSION]?.status || 'disconnected',
      user:   live[DEFAULT_SESSION]?.user   || null,
    }];

    if (isDbEnabled()) {
      const named = await listNamedSessions();
      for (const row of named) {
        out.push({
          name: row.name,
          isDefault: false,
          webhookUrl: row.webhook_url,
          phoneNumber: row.phone_number,
          status: live[row.name]?.status || row.status || 'disconnected',
          user:   live[row.name]?.user   || null,
          createdAt: row.created_at,
        });
      }
    }

    res.json({ success: true, maxSessions: setting.MAX_SESSIONS, sessions: out });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ── POST /sessions — create a new named session ──────────────────────
router.post('/', requireAdminOrApiKey, async (req, res) => {
  try {
    if (!isDbEnabled()) {
      return res.status(503).json({ success: false, error: 'DATABASE_URL is required to add a session beyond the default one.' });
    }
    const name       = String(req.body.name || '').trim();
    const webhookUrl = req.body.webhookUrl ? String(req.body.webhookUrl).trim() : null;

    if (!isValidSessionName(name)) {
      return res.status(400).json({ success: false, error: 'Session name must be 2-32 characters: letters, numbers, hyphens, underscores — and not "default".' });
    }
    if (webhookUrl && !/^https?:\/\/.+/i.test(webhookUrl)) {
      return res.status(400).json({ success: false, error: 'webhookUrl must be a valid http(s) URL.' });
    }
    const existing = await getNamedSession(name);
    if (existing) return res.status(409).json({ success: false, error: `A session named "${name}" already exists.` });

    if (!(await canCreateSession())) {
      return res.status(409).json({ success: false, error: `Maximum of ${setting.MAX_SESSIONS} sessions reached (including default).` });
    }

    await createNamedSession({ name, webhookUrl });
    res.json({ success: true, name });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ── PUT /sessions/:name — update a named session's webhook URL ───────
router.put('/:name', requireAdminOrApiKey, async (req, res) => {
  try {
    const { name } = req.params;
    if (name === DEFAULT_SESSION) {
      return res.status(400).json({ success: false, error: 'The default session\'s webhook URL is set via the WEBHOOK_URL env var, not here.' });
    }
    if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'DATABASE_URL is not configured.' });

    const existing = await getNamedSession(name);
    if (!existing) return res.status(404).json({ success: false, error: `No session named "${name}".` });

    const webhookUrl = req.body.webhookUrl !== undefined ? String(req.body.webhookUrl).trim() : undefined;
    if (webhookUrl && !/^https?:\/\/.+/i.test(webhookUrl)) {
      return res.status(400).json({ success: false, error: 'webhookUrl must be a valid http(s) URL.' });
    }
    await updateNamedSession(name, { webhookUrl });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ── DELETE /sessions/:name — remove a named session entirely ─────────
router.delete('/:name', requireAdminOrApiKey, async (req, res) => {
  try {
    const { name } = req.params;
    if (name === DEFAULT_SESSION) {
      return res.status(400).json({ success: false, error: 'The default session cannot be deleted — log it out from the Overview tab instead.' });
    }
    if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'DATABASE_URL is not configured.' });

    const sock = getSock(name);
    if (sock) await sock.logout().catch(() => null);
    await deleteNamedSession(name);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
