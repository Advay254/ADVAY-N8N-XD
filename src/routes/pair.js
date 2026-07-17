'use strict';

const router  = require('express').Router();
const path    = require('path');
const fs      = require('fs-extra');

const { getConnectionStatus, ensureConnecting } = require('../connection');
const { requireAdminOrApiKey } = require('../middleware'); // [PATCH]

const CREDS_PATH  = path.join(__dirname, '../../session/creds.json');

// [PATCH] The pairing UI used to live here, publicly reachable, and would
// render a live SESSION_ID (a full working credential) to anyone who knew
// the URL and had the shared API_KEY handy in localStorage. It now lives
// in the admin dashboard's Pairing tab, gated behind username/password
// login. This keeps old bookmarks/links working by forwarding them.
router.get('/', (req, res) => {
  res.redirect('/dashboard?tab=pairing');
});

// ── POST /pair/code  — request pairing code ──────────────────────────
router.post('/code', requireAdminOrApiKey, async (req, res) => {
  try {
    const { status } = getConnectionStatus();
    if (status === 'connected') {
      return res.json({ success: false, error: 'Already connected. Use GET /pair/session.' });
    }

    const phone = String(req.body.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: 'Valid phone with country code required. Example: 254703454155' });
    }

    let sock = await ensureConnecting();

    if (!sock) return res.status(503).json({ success: false, error: 'Socket not ready. Wait 5 seconds and retry.' });
    if (sock.authState?.creds?.registered) return res.status(400).json({ success: false, error: 'Already registered. Use GET /pair/session.' });

    console.log(`📤 Requesting pairing code for ${phone} at ${new Date().toISOString()}`);
    const raw  = await sock.requestPairingCode(phone);
    const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g)?.join('-') || String(raw);
    console.log(`📥 Code returned: ${code}`);

    return res.json({ success: true, code, phone });
  } catch (e) {
    console.log('❌ requestPairingCode threw:', e);
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) return res.status(429).json({ success: false, error: 'Rate limited. Wait 60 seconds.' });
    return res.status(500).json({ success: false, error: msg });
  }
});

// ── GET /pair/session  — export SESSION_ID ───────────────────────────
router.get('/session', requireAdminOrApiKey, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();
    if (status !== 'connected') return res.status(503).json({ success: false, error: `Not connected yet — status is "${status}". Complete pairing first.`, status });
    if (!fs.existsSync(CREDS_PATH)) return res.status(500).json({ success: false, error: 'creds.json missing.' });

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    JSON.parse(credsJson);
    return res.json({ success: true, sessionId: `advix~${Buffer.from(credsJson, 'utf8').toString('base64')}`, user });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ── GET /pair/status  — polled by UI ─────────────────────────────────
router.get('/status', requireAdminOrApiKey, (req, res) => {
  const { status, user } = getConnectionStatus();
  res.json({ success: true, status, user: user || null });
});

module.exports = router;
