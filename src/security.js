'use strict';

// Security headers, content security policies and the cross-site request
// guard for state-changing admin requests.

const setting = require('../setting');

// Default for everything that is not an HTML page (JSON API, files): nothing
// may be loaded or framed.
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// Scripts only from this origin; no inline scripts, no eval, no inline event
// handlers. Inline STYLES stay allowed because the pages use style attributes.
// Fonts come from Google Fonts (imported by theme.css).
const PAGE_CSP_BASE = {
  'default-src':     ["'none'"],
  'script-src':      ["'self'"],
  'style-src':       ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  'font-src':        ['https://fonts.gstatic.com'],
  'img-src':         ["'self'", 'data:'],
  'connect-src':     ["'self'"],
  'form-action':     ["'self'"],
  'base-uri':        ["'none'"],
  'object-src':      ["'none'"],
  'frame-ancestors': ["'none'"],
};

// The Buy Me a Coffee widget, on dashboard pages only. Its script host, its
// panel frame, and its images. Nothing else is opened up.
const BMC = {
  script: 'https://cdnjs.buymeacoffee.com',
  frame:  'https://www.buymeacoffee.com',
  img:    ['https://cdn.buymeacoffee.com', 'https://cdnjs.buymeacoffee.com', 'https://www.buymeacoffee.com'],
  style:  'https://cdnjs.buymeacoffee.com',
};

function buildCsp(directives) {
  return Object.entries(directives).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}

const LOGIN_CSP = buildCsp(PAGE_CSP_BASE);

// The public landing page: scripts, styles and images from this service only,
// no inline scripts. Inline style attributes and Google Fonts, as on the other
// pages. It makes one same-origin request (/health). No other page's policy is
// changed by this.
const LANDING_CSP = buildCsp({
  ...PAGE_CSP_BASE,
  'form-action': ["'none'"],
});

const DASHBOARD_CSP = buildCsp({
  ...PAGE_CSP_BASE,
  'script-src': [...PAGE_CSP_BASE['script-src'], BMC.script],
  'style-src':  [...PAGE_CSP_BASE['style-src'], BMC.style],
  'img-src':    [...PAGE_CSP_BASE['img-src'], ...BMC.img],
  'frame-src':  [BMC.frame],
});

function securityHeaders(req, res, next) {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', API_CSP);
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// ── Cross-site request guard ──────────────────────────────────────────
// A state-changing request that is not authenticated by an API key (so it
// relies on the browser's cookie) must carry the custom header, which a page
// on another site cannot add without a CORS preflight that this server never
// approves. If the browser also sent an Origin header it must match this site.
const CSRF_HEADER = 'x-advix-admin';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function sameOrigin(origin, req) {
  try {
    const u = new URL(origin);
    const proto = req.secure ? 'https:' : 'http:';
    return u.protocol === proto && u.host === req.get('host');
  } catch {
    return false;
  }
}

function csrfGuard(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.headers['x-api-key']) return next(); // not cookie-authenticated

  const origin = req.headers.origin;
  if (origin !== undefined && !sameOrigin(origin, req)) {
    return res.status(403).json({ success: false, error: 'Request origin not allowed.' });
  }
  if (req.get(CSRF_HEADER) !== '1') {
    return res.status(403).json({ success: false, error: 'Missing required request header.' });
  }
  next();
}

module.exports = { securityHeaders, csrfGuard, LOGIN_CSP, DASHBOARD_CSP, LANDING_CSP, API_CSP, CSRF_HEADER };
