'use strict';

/**
 * Pairing flow — no QR, no external site, self-healing on reconnects.
 *
 * HOW IT WORKS
 * ─────────────
 * Step 1  GET /pair/code?phone=263714757857
 *           • Stores your phone number in memory.
 *           • Requests a pairing code from WhatsApp for that number.
 *           • Returns XXXX-XXXX code valid for ~160 seconds.
 *           • On phone: WhatsApp → Settings → Linked Devices
 *                        → Link a Device → Link with phone number → enter code.
 *           • If the socket reconnects before you enter the code, a fresh code
 *             is issued automatically (check GET /pair/status or call this again).
 *
 * Step 2  GET /pair/status
 *           • Shows current code, how old it is, and connection status.
 *           • Use this to check if a fresh code was auto-issued after a reconnect.
 *
 * Step 3  GET /pair/session   (call AFTER WhatsApp confirms "Device linked")
 *           • Returns { sessionId: "advix~<base64>" }
 *           • Set that as the SESSION_ID env var on Render → redeploy → done forever.
 *
 * All routes require X-API-Key header. None require an active WA connection.
 */

const router = require('express').Router();
const path   = require('path');
const fs     = require('fs-extra');

const {
  getSock,
  getConnectionStatus,
  setPairingPhone,
  getPairingState,
} = require('../connection');

const { authMiddleware } = require('../middleware');

const CREDS_PATH    = path.join(__dirname, '../../session/creds.json');
const CODE_TTL_SEC  = 160; // WhatsApp invalidates pairing codes after ~160 s

// ════════════════════════════════════════════════════════════
//  GET /pair/code?phone=263714757857
// ════════════════════════════════════════════════════════════
router.get('/code', authMiddleware, async (req, res) => {
  try {
    const { status } = getConnectionStatus();

    if (status === 'connected') {
      return res.status(400).json({
        success: false,
        error:   'Already connected. Call GET /pair/session to export your SESSION_ID.',
      });
    }

    // Validate phone
    const phone = String(req.query.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({
        success: false,
        error:   'Provide ?phone= with full number, digits only, country code first. Example: ?phone=263714757857',
      });
    }

    const sock = getSock();
    if (!sock) {
      return res.status(503).json({
        success: false,
        error:   'Socket not ready. Wait 3–5 seconds after server start, then retry.',
      });
    }

    if (sock.authState?.creds?.registered) {
      return res.status(400).json({
        success: false,
        error:   'Session already registered. Call GET /pair/session to export it.',
      });
    }

    // Register the phone so connection.js auto-renews the code on any reconnect
    setPairingPhone(phone);

    // Request a fresh code from WhatsApp now
    const raw   = await sock.requestPairingCode(phone);
    const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const code  = clean.match(/.{1,4}/g)?.join('-') || raw;

    return res.json({
      success:          true,
      pairingCode:      code,
      phone,
      validForSeconds:  CODE_TTL_SEC,
      warning:          `You have ~${CODE_TTL_SEC} seconds to enter this code. If the socket reconnects before you do, call GET /pair/status for the latest code — it is renewed automatically.`,
      steps: [
        '1. Open WhatsApp on your phone.',
        '2. Go to Settings → Linked Devices → Link a Device.',
        '3. Tap "Link with phone number instead".',
        `4. Enter the code: ${code}`,
        '5. Wait for "Device linked" confirmation (~5 seconds).',
        '6. Call GET /pair/session to export your SESSION_ID.',
      ],
    });

  } catch (e) {
    const msg = e.message || String(e);
    if (msg.includes('rate-overlimit') || msg.includes('429')) {
      return res.status(429).json({
        success: false,
        error:   'WhatsApp rate-limited this request. Wait 60 seconds and retry.',
      });
    }
    if (msg.includes('not-supported') || msg.includes('forbidden')) {
      return res.status(400).json({
        success: false,
        error:   'This number cannot be paired. It may already have too many linked devices.',
      });
    }
    return res.status(500).json({ success: false, error: msg });
  }
});

// ════════════════════════════════════════════════════════════
//  GET /pair/status
//  Check the current pairing code without requesting a new one.
//  Also shows whether a fresh code was auto-issued after a reconnect.
// ════════════════════════════════════════════════════════════
router.get('/status', authMiddleware, (req, res) => {
  const { status }                      = getConnectionStatus();
  const { phone, code, issuedAt, ageSeconds } = getPairingState();

  const expired = ageSeconds !== null && ageSeconds > CODE_TTL_SEC;

  return res.json({
    success:          true,
    connectionStatus: status,
    pairing: {
      phone:          phone  || null,
      code:           code   || null,
      issuedAt:       issuedAt ? new Date(issuedAt).toISOString() : null,
      ageSeconds,
      expired,
      hint: !phone
        ? 'Call GET /pair/code?phone=YOUR_NUMBER to start pairing.'
        : expired
          ? 'Code has expired. A new one will be issued automatically on the next reconnect, or call /pair/code again.'
          : code
            ? `Code is still valid (~${Math.max(0, CODE_TTL_SEC - ageSeconds)}s remaining). Enter it in WhatsApp now.`
            : 'Code not yet issued for this socket. Call /pair/code to request one.',
    },
  });
});

// ════════════════════════════════════════════════════════════
//  GET /pair/session
//  Call AFTER WhatsApp confirms "Device linked".
//  Returns the advix~<base64> SESSION_ID to paste into Render.
// ════════════════════════════════════════════════════════════
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();

    if (status !== 'connected') {
      return res.status(503).json({
        success: false,
        error:   `Not connected yet — status is "${status}". Complete pairing first.`,
        status,
        tip:     'After entering the code in WhatsApp, wait ~5 seconds then retry this endpoint.',
      });
    }

    if (!fs.existsSync(CREDS_PATH)) {
      return res.status(500).json({
        success: false,
        error:   'session/creds.json not found even though status is connected — unexpected.',
      });
    }

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    JSON.parse(credsJson); // validate before encoding

    const base64    = Buffer.from(credsJson, 'utf8').toString('base64');
    const sessionId = `advix~${base64}`;

    return res.json({
      success:   true,
      sessionId,
      user,
      nextSteps: [
        '1. Copy the entire sessionId value above (including "advix~").',
        '2. Render dashboard → your service → Environment → set SESSION_ID = that value.',
        '3. Save → Redeploy.',
        '4. Bot reconnects automatically on every restart from now on — no re-pairing ever.',
      ],
    });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
