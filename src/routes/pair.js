'use strict';

// Mounted at /pair (API key) and /sessions/:name/pair (dashboard).
// Linking is by pairing code only.
const router = require('express').Router({ mergeParams: true });

const { getConnectionStatus, beginPairing, PairingError } = require('../connection');
const { connectionAuth } = require('../middleware');
const connectionsDb = require('../db/connections');

// Old bookmarks: the pairing UI lives in the dashboard.
router.get('/', (req, res) => {
  const name = req.params.name;
  res.redirect(name ? `/dashboard?tab=sessions&session=${encodeURIComponent(name)}` : '/dashboard?tab=sessions');
});

// POST .../pair/code  request a pairing code
router.post('/code', connectionAuth, async (req, res) => {
  const connId = req.connId;
  try {
    const { status } = getConnectionStatus(connId);
    if (status === 'connected') {
      return res.status(409).json({ success: false, error: 'Already connected.' });
    }

    const phone = String(req.body.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: 'Valid phone with country code required. Example: 1234567890' });
    }

    const sock = await beginPairing(connId);
    if (!sock) return res.status(503).json({ success: false, error: 'Socket not ready. Wait 5 seconds and retry.' });
    if (sock.authState?.creds?.registered) return res.status(409).json({ success: false, error: 'Already registered.' });

    const raw  = await sock.requestPairingCode(phone);
    const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g)?.join('-') || String(raw);
    return res.json({ success: true, code, phone });
  } catch (e) {
    if (e instanceof PairingError) return res.status(e.statusCode).json({ success: false, error: e.message });
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) return res.status(429).json({ success: false, error: 'Rate limited. Wait 60 seconds.' });
    return res.status(500).json({ success: false, error: msg });
  }
});

// GET .../pair/status  polled by the dashboard
router.get('/status', connectionAuth, async (req, res) => {
  const { status, user } = getConnectionStatus(req.connId);
  const row = connectionsDb.peek(req.connId);
  res.json({ success: true, status, user: user || null, linkState: row ? row.linkState : null });
});

module.exports = router;
