'use strict';

// Mounted under the admin base path (ADMIN_PATH, or the site root).
const router = require('express').Router();
const {
  attemptLogin, setAdminCookie, clearAdminCookie, revokeSession, getSession,
} = require('../adminAuth');
const { bodyOf } = require('../validate');
const setting = require('../../setting');

// POST /auth/login
router.post('/login', async (req, res) => {
  const body = bodyOf(req);
  const { username, password } = body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password
      || username.length > 256 || password.length > 1024) {
    return res.status(400).json({ success: false, error: 'Enter your username and password.' });
  }

  const result = await attemptLogin(req.ip || 'unknown', username, password);
  if (!result.ok) {
    if (result.retryAfterSec) res.setHeader('Retry-After', String(result.retryAfterSec));
    return res.status(result.status).json({ success: false, error: result.error });
  }

  const expiresAt = setAdminCookie(res);
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, expiresAt });
});

// POST /auth/logout: clears the cookie and invalidates this token server-side.
router.post('/logout', (req, res) => {
  revokeSession(req);
  clearAdminCookie(res);
  res.json({ success: true });
});

// GET /auth/status
router.get('/status', (req, res) => {
  const s = getSession(req);
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    authenticated: !!s,
    expiresAt: s ? s.exp : null,
    // Only for a signed-in admin: when this login started and the admin name.
    issuedAt: s ? s.iat : null,
    username: s ? setting.ADMIN_USERNAME : null,
    sessionHours: setting.ADMIN_SESSION_HOURS,
  });
});

module.exports = router;
