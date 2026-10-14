'use strict';

// The public landing page, served at the root path.
//
// It never mentions or links to the login page or the dashboard, whatever
// ADMIN_PATH is set to. Only the files the page needs are public here;
// everything else under /assets stays behind the admin base path (or, with no
// ADMIN_PATH, is served by the admin router as before).

const router = require('express').Router();
const fs     = require('fs');
const path   = require('path');
const { LANDING_CSP } = require('../security');

const PUBLIC_DIR = path.join(__dirname, '../../public');
const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

router.get('/', (req, res) => {
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': LANDING_CSP,
    'Cache-Control': 'public, max-age=300',
  });
  res.send(html);
});

const PUBLIC_ASSETS = {
  '/assets/css/tokens.css':     'assets/css/tokens.css',
  '/assets/css/base.css':       'assets/css/base.css',
  '/assets/css/components.css': 'assets/css/components.css',
  '/assets/css/landing.css':    'assets/css/landing.css',
  '/assets/js/shared/icons.js': 'assets/js/shared/icons.js',
  '/assets/js/shared/ui.js':    'assets/js/shared/ui.js',
  '/assets/js/landing.js':      'assets/js/landing.js',
};
for (const [url, file] of Object.entries(PUBLIC_ASSETS)) {
  router.get(url, (req, res) => {
    res.set('Cache-Control', 'public, max-age=300, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, file), { dotfiles: 'deny' });
  });
}

module.exports = router;
