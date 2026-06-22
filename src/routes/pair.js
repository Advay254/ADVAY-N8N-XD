'use strict';

/**
 * Self-hosted pairing — no external sites needed.
 *
 * Step 1  GET /pair/code?phone=254703454155
 *           Returns an 8-digit code. Enter it in WhatsApp immediately.
 *           WhatsApp → Settings → Linked Devices → Link a Device
 *           → Link with phone number → enter code.
 *
 * Step 2  GET /pair/session
 *           After "Device linked" appears on your phone, call this.
 *           Returns { sessionId: "advix~..." } — paste into Render env vars.
 */

const router = require('express').Router();
const path   = require('path');
const fs     = require('fs-extra');

const { getSock, getConnectionStatus } = require('../connection');
const { authMiddleware }               = require('../middleware');

const CREDS_PATH = path.join(__dirname, '../../session/creds.json');

// ─── GET /pair/code?phone=254703454155 ───────────────────────────────
router.get('/code', authMiddleware, async (req, res) => {
  try {
    const { status } = getConnectionStatus();

    if (status === 'connected') {
      return res.status(400).json({
        success: false,
        error:   'Already connected. Call GET /pair/session to export your SESSION_ID.',
      });
    }

    // Strip everything except digits
    const phone = String(req.query.phone || '').replace(/\D/g, '');

    if (!phone || phone.length < 7) {
      return res.status(400).json({
        success: false,
        error:   'Provide ?phone= with full number, digits only, country code first. Example: ?phone=254703454155',
      });
    }

    const sock = getSock();
    if (!sock) {
      return res.status(503).json({
        success: false,
        error:   'Socket not ready yet. Wait 5 seconds after server start and retry.',
      });
    }

    if (sock.authState?.creds?.registered) {
      return res.status(400).json({
        success: false,
        error:   'Already registered. Call GET /pair/session to export your SESSION_ID.',
      });
    }

    // Baileys 7.x requires the phone number without country code prefix
    // but WITH the country code digits — just pure digits, no +, no spaces
    const code = await sock.requestPairingCode(phone);

    // Format as XXXX-XXXX for readability
    const formatted = String(code).replace(/[^A-Z0-9]/gi, '').toUpperCase()
      .match(/.{1,4}/g)?.join('-') || code;

    return res.json({
      success:     true,
      pairingCode: formatted,
      phone,
      steps: [
        '1. Open WhatsApp on your phone.',
        '2. Settings → Linked Devices → Link a Device.',
        '3. Tap "Link with phone number instead".',
        `4. Enter: ${formatted}`,
        '5. Once "Device linked" appears, call GET /pair/session.',
      ],
    });

  } catch (e) {
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) {
      return res.status(429).json({ success: false, error: 'Rate limited by WhatsApp. Wait 60 seconds.' });
    }
    return res.status(500).json({ success: false, error: msg });
  }
});

// ─── GET /pair/session ────────────────────────────────────────────────
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();

    if (status !== 'connected') {
      return res.status(503).json({
        success: false,
        error:   `Not connected yet. Status: "${status}". Complete pairing first.`,
      });
    }

    if (!fs.existsSync(CREDS_PATH)) {
      return res.status(500).json({
        success: false,
        error:   'creds.json not found. This should not happen when connected.',
      });
    }

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    JSON.parse(credsJson); // validate

    const sessionId = `advix~${Buffer.from(credsJson, 'utf8').toString('base64')}`;

    return res.json({
      success:  true,
      sessionId,
      user,
      next:     'Set SESSION_ID to this value in Render env vars, then redeploy.',
    });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
