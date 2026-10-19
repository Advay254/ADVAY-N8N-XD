'use strict';

// Session repair for one contact, per connection. Mounted at /session-repair (connection
// API key) and /sessions/:name/session-repair (dashboard login).
//
//   POST /session-repair   { chat: "254700000000" }
//
// Deletes ONLY the stored Signal session and the cached device list of that one contact,
// so a fresh session is negotiated on the next send. It never touches the connection's own
// credentials, identity keys or pre-keys, or any other contact. Started by hand only; the
// gateway never does this by itself.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const { requireDb } = require('../middleware');

const lastRun = new Map();   // connection id -> time of the last repair
const COOLDOWN_MS = 3_000;

router.post('/', requireDb, route('POST /session-repair', async (req, res) => {
  const b = V.bodyOf(req);
  const phone = V.phone(b.chat, 'chat');
  const now = Date.now();
  if (now - (lastRun.get(req.connId) || 0) < COOLDOWN_MS) {
    return res.status(429).json({ success: false, error: 'A repair was just run for this connection. Wait a few seconds and try again.' });
  }
  lastRun.set(req.connId, now);
  const r = await require('../connection').repairContactSession(req.connId, phone);
  res.json({
    success: true,
    chat: phone,
    sessionsRemoved: r.sessionsRemoved,
    deviceListCleared: r.deviceListCleared,
    note: r.sessionsRemoved || r.deviceListCleared
      ? 'The stored session for this contact was forgotten. A fresh one is negotiated on the next message you send to it.'
      : 'Nothing was stored for this contact, so there was nothing to remove.',
  });
}));

module.exports = router;
