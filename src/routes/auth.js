'use strict';

const router  = require('express').Router();
const crypto  = require('crypto');
const setting = require('../../setting');
const {
  setAdminCookie, clearAdminCookie, hasValidAdminSession,
  loginRateLimit, recordLoginFailure, recordLoginSuccess, MAX_ATTEMPTS,
} = require('../adminAuth');

function timingSafeStrEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // still run a comparison of equal length to avoid a length-based timing leak
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// ── POST /auth/login ─────────────────────────────────────────────────
router.post('/login', loginRateLimit, (req, res) => {
  if (!setting.ADMIN_USERNAME || !setting.ADMIN_PASSWORD) {
    return res.status(503).json({ success: false, error: 'Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD.' });
  }

  const { username = '', password = '' } = req.body || {};
  const userOk = timingSafeStrEqual(username, setting.ADMIN_USERNAME);
  const passOk = timingSafeStrEqual(password, setting.ADMIN_PASSWORD);

  if (!userOk || !passOk) {
    const rec = recordLoginFailure(req);
    const remaining = Math.max(0, MAX_ATTEMPTS - rec.count);
    return res.status(401).json({
      success: false,
      error: remaining > 0
        ? `Invalid username or password. ${remaining} attempt(s) left before a temporary lockout.`
        : 'Invalid username or password. Too many attempts — temporarily locked out.',
    });
  }

  recordLoginSuccess(req);
  setAdminCookie(res);
  res.json({ success: true });
});

// ── POST /auth/logout ────────────────────────────────────────────────
router.post('/logout', (req, res) => {
  clearAdminCookie(res);
  res.json({ success: true });
});

// ── GET /auth/status ─────────────────────────────────────────────────
router.get('/status', (req, res) => {
  res.json({ success: true, authenticated: hasValidAdminSession(req) });
});

module.exports = router;
