'use strict';

// [PATCH] mergeParams:true — this router is mounted at BOTH /pair (default
// session, unscoped, exactly as before) AND /sessions/:name/pair (any named
// session). mergeParams is required for req.params.name to be visible here
// when mounted the second way.
const router  = require('express').Router({ mergeParams: true });
const path    = require('path');
const fs      = require('fs-extra');

const { getConnectionStatus, ensureConnecting } = require('../connection');
const { requireAdminOrApiKey } = require('../middleware');
const { pool, isDbEnabled }    = require('../db/pool'); // [PATCH]

const CREDS_PATH = path.join(__dirname, '../../session/creds.json');

function sessionNameOf(req) { return req.params.name || 'default'; } // [PATCH]

// [PATCH] The pairing UI used to live here, publicly reachable, and would
// render a live SESSION_ID (a full working credential) to anyone who knew
// the URL and had the shared API_KEY handy in localStorage. It now lives
// in the admin dashboard's Sessions tab, gated behind username/password
// login. This keeps old bookmarks/links working by forwarding them.
router.get('/', (req, res) => {
  const name = sessionNameOf(req);
  res.redirect(name === 'default' ? '/dashboard?tab=sessions' : `/dashboard?tab=sessions&session=${encodeURIComponent(name)}`);
});

// ── POST /pair/code  (or /sessions/:name/pair/code)  — request pairing code
router.post('/code', requireAdminOrApiKey, async (req, res) => {
  const sessionName = sessionNameOf(req);
  try {
    const { status } = getConnectionStatus(sessionName);
    if (status === 'connected') {
      return res.json({ success: false, error: 'Already connected. Use GET .../pair/session.' });
    }

    const phone = String(req.body.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: 'Valid phone with country code required. Example: 1234567890' });
    }

    let sock = await ensureConnecting(sessionName);

    if (!sock) return res.status(503).json({ success: false, error: 'Socket not ready. Wait 5 seconds and retry.' });
    if (sock.authState?.creds?.registered) return res.status(400).json({ success: false, error: 'Already registered. Use GET .../pair/session.' });

    console.log(`📤 Requesting pairing code for ${phone} [${sessionName}] at ${new Date().toISOString()}`);
    const raw  = await sock.requestPairingCode(phone);
    const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g)?.join('-') || String(raw);
    console.log(`📥 Code returned [${sessionName}]: ${code}`);

    return res.json({ success: true, code, phone });
  } catch (e) {
    console.log(`❌ requestPairingCode threw [${sessionName}]:`, e);
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) return res.status(429).json({ success: false, error: 'Rate limited. Wait 60 seconds.' });
    return res.status(500).json({ success: false, error: msg });
  }
});

// ── GET /pair/session  (or /sessions/:name/pair/session)  — export SESSION_ID
router.get('/session', requireAdminOrApiKey, async (req, res) => {
  const sessionName = sessionNameOf(req);
  try {
    const { status, user } = getConnectionStatus(sessionName);
    if (status !== 'connected') return res.status(503).json({ success: false, error: `Not connected yet — status is "${status}". Complete pairing first.`, status });

    // [PATCH] DB-backed sessions (required for anything beyond "default",
    // and optional-but-common for "default" too) never write creds.json at
    // all — this previously only ever read the file, so exporting a
    // SESSION_ID for a DB-backed connection silently failed. Now checks
    // both storage backends.
    let credsJson;
    if (isDbEnabled()) {
      const dbRes = await pool.query('SELECT value FROM wa_auth_state WHERE session_name = $1 AND key = $2', [sessionName, 'creds']);
      if (!dbRes.rows.length) return res.status(500).json({ success: false, error: 'No stored credentials found for this session.' });
      credsJson = JSON.stringify(dbRes.rows[0].value);
    } else {
      if (!fs.existsSync(CREDS_PATH)) return res.status(500).json({ success: false, error: 'creds.json missing.' });
      credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    }
    JSON.parse(credsJson); // validate
    return res.json({ success: true, sessionId: `advix~${Buffer.from(credsJson, 'utf8').toString('base64')}`, user });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ── GET /pair/status  (or /sessions/:name/pair/status)  — polled by UI ──
router.get('/status', requireAdminOrApiKey, (req, res) => {
  const { status, user } = getConnectionStatus(sessionNameOf(req));
  res.json({ success: true, status, user: user || null });
});

module.exports = router;
