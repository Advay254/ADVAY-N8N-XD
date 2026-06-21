'use strict';

/**
 * Pairing flow — no QR, no external site.
 *
 * Step 1  GET /pair/code?phone=263714757857
 *           → Returns an 8-digit code.
 *           → On phone: WhatsApp → Settings → Linked Devices
 *                        → Link a Device → Link with phone number → enter code.
 *
 * Step 2  GET /pair/session   (call after WhatsApp confirms pairing)
 *           → Returns  { sessionId: "advix~<base64>" }
 *           → Copy that value → set as SESSION_ID env var on Render → redeploy.
 *           → From that point on the bot reconnects automatically, forever.
 *
 * Both routes require the X-API-Key header but do NOT require an active
 * WhatsApp connection — no connection guard needed here by design.
 */

const router = require('express').Router();
const path   = require('path');
const fs     = require('fs-extra');

const { getSock, getConnectionStatus } = require('../connection');
const { authMiddleware }               = require('../middleware');

const CREDS_PATH = path.join(__dirname, '../../session/creds.json');

// ════════════════════════════════════════════════════════════
//  GET /pair/code?phone=263714757857
// ════════════════════════════════════════════════════════════
router.get('/code', authMiddleware, async (req, res) => {
  try {
    // Reject if already fully connected
    const { status } = getConnectionStatus();
    if (status === 'connected') {
      return res.status(400).json({
        success: false,
        error:   'Already connected. Call GET /pair/session to export your SESSION_ID.',
      });
    }

    // Validate phone number
    const phone = String(req.query.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({
        success: false,
        error:   'Provide ?phone= with your full number (digits only, country code included). Example: ?phone=263714757857',
      });
    }

    // Socket must be initialised (connectToWhatsApp already called in index.js)
    const sock = getSock();
    if (!sock) {
      return res.status(503).json({
        success: false,
        error:   'Socket not ready. Wait 3–5 seconds after server start, then retry.',
      });
    }

    // Guard: creds already registered means a session exists
    if (sock.authState?.creds?.registered) {
      return res.status(400).json({
        success: false,
        error:   'A session is already registered. Call GET /pair/session to export it.',
      });
    }

    // Request the code from WhatsApp.
    // Baileys sends an auth request to WA servers and returns the 8-char code.
    const raw  = await sock.requestPairingCode(phone);

    // Normalise to uppercase, strip non-alphanum, then format as XXXX-XXXX
    const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const code  = clean.match(/.{1,4}/g)?.join('-') || raw;

    return res.json({
      success:     true,
      pairingCode: code,
      phone,
      steps: [
        'Open WhatsApp on your phone.',
        'Go to Settings → Linked Devices → Link a Device.',
        'Tap "Link with phone number instead".',
        `Enter the code: ${code}`,
        'Wait for "Device linked" confirmation.',
        'Then call GET /pair/session to get your SESSION_ID.',
      ],
    });
  } catch (e) {
    // Common Baileys errors and friendlier messages
    const msg = e.message || String(e);
    if (msg.includes('rate-overlimit') || msg.includes('429')) {
      return res.status(429).json({
        success: false,
        error:   'WhatsApp rate-limited the pairing request. Wait 60 seconds and try again.',
      });
    }
    if (msg.includes('not-supported') || msg.includes('forbidden')) {
      return res.status(400).json({
        success: false,
        error:   'This number cannot be paired (it may already be linked to too many devices).',
      });
    }
    return res.status(500).json({ success: false, error: msg });
  }
});

// ════════════════════════════════════════════════════════════
//  GET /pair/session
//  Call this AFTER WhatsApp confirms the pairing.
//  Returns the advix~<base64> string to use as SESSION_ID.
// ════════════════════════════════════════════════════════════
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();

    if (status !== 'connected') {
      return res.status(503).json({
        success: false,
        error:   `Not connected yet — status is "${status}". Complete pairing first, then retry.`,
        status,
      });
    }

    if (!fs.existsSync(CREDS_PATH)) {
      return res.status(500).json({
        success: false,
        error:   'session/creds.json not found. This should not happen when status is connected.',
      });
    }

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');

    // Validate it's proper JSON before encoding
    JSON.parse(credsJson);

    const base64    = Buffer.from(credsJson, 'utf8').toString('base64');
    const sessionId = `advix~${base64}`;

    return res.json({
      success:   true,
      sessionId,
      user,
      nextSteps: [
        '1. Copy the sessionId string above (the whole thing including "advix~").',
        '2. On Render: go to your service → Environment → add or update SESSION_ID.',
        '3. Paste the sessionId as the value.',
        '4. Save and redeploy.',
        '5. The bot will reconnect automatically on every restart from now on.',
      ],
    });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
