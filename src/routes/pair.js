'use strict';

// Mounted at /pair (API key) and /sessions/:name/pair (dashboard).
// Linking is by pairing code only.
const router = require('express').Router({ mergeParams: true });

const { getConnectionStatus, beginPairing } = require('../connection');
const { connectionAuth }   = require('../middleware');
const connectionsDb        = require('../db/connections');
const { route }            = require('../http');
const V                    = require('../validate');

// POST .../pair/code: request a pairing code
router.post('/code', connectionAuth, route('POST /pair/code', async (req, res) => {
  const connId = req.connId;
  const { status } = getConnectionStatus(connId);
  if (status === 'connected') {
    return res.status(409).json({ success: false, error: 'Already connected.' });
  }

  const phone = V.phone(V.bodyOf(req).phone, 'phone');

  const sock = await beginPairing(connId);
  if (!sock) return res.status(503).json({ success: false, error: 'Socket not ready. Wait 5 seconds and retry.' });
  if (sock.authState?.creds?.registered) return res.status(409).json({ success: false, error: 'Already registered.' });

  let raw;
  try {
    raw = await sock.requestPairingCode(phone);
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (msg.includes('rate') || msg.includes('429')) {
      return res.status(429).json({ success: false, error: 'Rate limited. Wait 60 seconds.' });
    }
    throw e;
  }
  const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g)?.join('-') || String(raw);
  res.json({ success: true, code, phone });
}));

// GET .../pair/status: polled by the dashboard
router.get('/status', connectionAuth, (req, res) => {
  const { status, user } = getConnectionStatus(req.connId);
  const row = connectionsDb.peek(req.connId);
  res.json({ success: true, status, user: user || null, linkState: row ? row.linkState : null });
});

module.exports = router;
