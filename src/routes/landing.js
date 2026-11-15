'use strict';

// The public website: home, about, blog, and the files search engines and AI tools look for
// (robots.txt, sitemap.xml, llms.txt, manifest, icons, social image).
//
// It never mentions or links to the login page or the dashboard, whatever ADMIN_PATH is set to, and
// the sitemap lists only these public pages. Everything else under /assets stays behind the admin base
// path; only the few files the public pages use are served here.

const router = require('express').Router();
const path   = require('path');
const { LANDING_CSP } = require('../security');
const layout = require('../site/layout');
const pages  = require('../site/pages');
const blog   = require('../site/posts');

const PUBLIC_DIR = path.join(__dirname, '../../public');

function html(res, body) {
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': LANDING_CSP,
    'X-Robots-Tag': 'index, follow',
    'Cache-Control': 'public, max-age=300',
  });
  res.send(body);
}

function file(res, type, body, maxAge = 3600) {
  res.set({ 'Content-Type': type, 'X-Robots-Tag': type.startsWith('text/html') ? 'index, follow' : 'all', 'Cache-Control': `public, max-age=${maxAge}` });
  res.send(body);
}

router.get('/', (req, res) => html(res, pages.home(req)));
router.get('/about', (req, res) => html(res, pages.about(req)));
router.get('/blog', (req, res) => html(res, blog.index(req)));
router.get('/blog/:slug', (req, res, next) => {
  const out = blog.post(req, req.params.slug);
  if (!out) return next();
  html(res, out);
});

// ── Files for crawlers and tools ──────────────────────────────────────
router.get('/robots.txt', (req, res) => {
  const base = layout.origin(req);
  file(res, 'text/plain; charset=utf-8', `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`);
});

router.get('/sitemap.xml', (req, res) => {
  const base = layout.origin(req);
  const day = new Date().toISOString().slice(0, 10);
  const urls = [
    ['/', '1.0', 'weekly', day],
    ['/about', '0.6', 'monthly', day],
    ['/blog', '0.8', 'weekly', day],
    ...blog.POSTS.map((p) => [`/blog/${p.slug}`, '0.7', 'monthly', p.date]),
  ];
  file(res, 'application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(([p, pr, cf, lm]) => `  <url><loc>${layout.esc(base + p)}</loc><lastmod>${lm}</lastmod><changefreq>${cf}</changefreq><priority>${pr}</priority></url>`).join('\n')}\n</urlset>\n`);
});

router.get('/llms.txt', (req, res) => {
  const base = layout.origin(req);
  const n = layout.NAME();
  const lines = [
    `# ${n}`,
    '',
    `> ${n} is a self-hosted WhatsApp gateway for n8n and any backend. Send messages with one HTTP call, receive signed webhooks, and keep sending within safety limits. It is an independent project, not the WhatsApp Business Platform, and not affiliated with WhatsApp or Meta.`,
    '',
    '## Key facts',
    '- Link a normal WhatsApp account by QR code or pairing code. Several connections can run side by side.',
    '- Send text, media, polls, buttons, lists and link buttons with JSON requests. Authenticate with an API key in the x-api-key header.',
    '- Receive messages, replies, button taps and poll votes as webhooks. Up to three webhooks per connection, each with its own events.',
    '- Every webhook is signed: X-ADVIX-Signature is sha256= plus the hex HMAC-SHA256 of "<timestamp>.<body>", with X-ADVIX-Timestamp.',
    '- A safety layer paces sending, applies daily limits with warm-up for new numbers, and pauses automation when a person replies.',
    '- Automating a normal WhatsApp account can break WhatsApp terms and can get a number restricted. The safety layer lowers the risk but cannot remove it.',
    '- Runs on Node.js with Postgres; S3 compatible storage is optional.',
    '',
    '## Pages',
    `- [Home](${base}/): overview and FAQ`,
    `- [About](${base}/about): what it is, who it is for, what it will not do`,
    `- [Blog](${base}/blog): practical guides`,
    ...blog.POSTS.map((p) => `- [${p.title}](${base}/blog/${p.slug}): ${p.description}`),
    '',
  ];
  file(res, 'text/plain; charset=utf-8', lines.join('\n'));
});

router.get('/site.webmanifest', (req, res) => {
  const n = layout.NAME();
  file(res, 'application/manifest+json; charset=utf-8', JSON.stringify({ name: n, short_name: n, description: 'WhatsApp for n8n and any backend.', start_url: '/', display: 'browser', background_color: '#F3F6F5', theme_color: '#0A7A5C', icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] }));
});

router.get(['/favicon.svg', '/logo.svg'], (req, res) => file(res, 'image/svg+xml', layout.logoSvg(), 86400));
router.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));
// Placeholder social image until the official one is ready. Some networks only show PNG or JPEG;
// swap this route for a static file at that point.
router.get('/og.svg', (req, res) => file(res, 'image/svg+xml', layout.ogSvg(layout.NAME()), 86400));

// ── Assets the public pages use ───────────────────────────────────────
const PUBLIC_ASSETS = {
  '/assets/css/tokens.css':     'assets/css/tokens.css',
  '/assets/css/site.css':       'assets/css/site.css',
  '/assets/js/site.js':         'assets/js/site.js',
  '/assets/js/shared/feel.js':  'assets/js/shared/feel.js',
};
for (const [url, f] of Object.entries(PUBLIC_ASSETS)) {
  router.get(url, (req, res) => {
    res.set('Cache-Control', 'public, max-age=300, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, f), { dotfiles: 'deny' });
  });
}

module.exports = router;
