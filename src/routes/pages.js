'use strict';

const router  = require('express').Router();
const path    = require('path');
const { requireAdminPage } = require('../middleware');
const { hasValidAdminSession } = require('../adminAuth');

const PUBLIC_DIR = path.join(__dirname, '../../public');

// ── GET /  — splash + public landing page ────────────────────────────
router.get('/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ── GET /login  — public, but skip straight to dashboard if already in ──
router.get('/login', (req, res) => {
  if (hasValidAdminSession(req)) return res.redirect('/dashboard');
  res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

// ── GET /dashboard  — admin only ─────────────────────────────────────
router.get('/dashboard', requireAdminPage, (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'dashboard.html'));
});

module.exports = router;
