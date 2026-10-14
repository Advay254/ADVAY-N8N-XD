'use strict';

// Login page and dashboard. Mounted under the admin base path, so with
// ADMIN_PATH set they live at <ADMIN_PATH>/login and <ADMIN_PATH>/dashboard,
// and otherwise at /login and /dashboard.
//
// The HTML files are read once at startup. Two things are filled in:
//   - the meta tag the scripts read to learn the base path
//   - the product name (one constant, SERVICE_NAME in setting.js)
//   - the /assets/ prefix, because static files are served under the base too

const router  = require('express').Router();
const fs      = require('fs');
const path    = require('path');
const setting = require('../../setting');
const { requireAdminPage } = require('../middleware');
const { hasValidAdminSession } = require('../adminAuth');
const { LOGIN_CSP, DASHBOARD_CSP } = require('../security');

const PUBLIC_DIR = path.join(__dirname, '../../public');
const BASE = setting.ADMIN_BASE;

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function load(file) {
  return fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8')
    .replace('__ADMIN_BASE__', escAttr(BASE))
    .split('__PRODUCT_NAME__').join(escAttr(setting.SERVICE_NAME))
    .replace(/(href|src)="\/assets\//g, `$1="${escAttr(BASE)}/assets/`);
}

const pages = { login: load('login.html'), dashboard: load('dashboard.html') };

function sendPage(res, html, csp) {
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': csp,
    'Cache-Control': 'no-store',
  });
  res.send(html);
}

router.get('/login', (req, res) => {
  if (hasValidAdminSession(req)) return res.redirect(`${BASE}/dashboard`);
  sendPage(res, pages.login, LOGIN_CSP);
});

router.get('/dashboard', requireAdminPage, (req, res) => {
  sendPage(res, pages.dashboard, DASHBOARD_CSP);
});

module.exports = router;
