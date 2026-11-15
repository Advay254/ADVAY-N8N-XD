'use strict';

// The shared frame of every public page: head tags (description, canonical, Open Graph, Twitter, JSON-LD),
// header, footer, and the brand SVGs. Public pages never mention or link to the dashboard or its path.

const setting = require('../../setting');

const NAME = () => setting.SERVICE_NAME || 'ADVIX-MD';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON for a <script type="application/ld+json"> block: no way to close the tag early.
const ld = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

// The address this site is reached at, for canonical links, the sitemap and social cards.
function origin(req) {
  const fixed = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  if (fixed) return fixed.replace(/\/+$/, '');
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  return `${proto}://${req.get('host')}`;
}

const ICONS = {
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',
};
const icon = (n) => `<span class="ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg></span>`;

// Placeholder brand mark until the official one is ready: swap this one function (and /og.svg) to rebrand everything.
const logoMark = () => '<svg viewBox="0 0 64 64" role="img" aria-label="Logo" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" rx="16" fill="#0A7A5C"/><path d="M32 14c-9.4 0-17 6.8-17 15.2 0 4.2 1.9 8 5 10.7L18.6 48l8.1-3.6c1.7.4 3.4.6 5.3.6 9.4 0 17-6.800 17-15.200S41.400 14 32 14z" fill="#fff"/><path d="m33.500 21-6.500 9.500h5l-1.500 7.500 7-10h-5.200z" fill="#FFB020"/></svg>';

function logoSvg() { return logoMark().replace(' role="img" aria-label="Logo"', ''); }

function ogSvg(name) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0C1A16"/><stop offset="1" stop-color="#0A4D3B"/></linearGradient></defs><rect width="1200" height="630" fill="url(#g)"/><g transform="translate(96 96) scale(1.9)"><rect width="64" height="64" rx="16" fill="#0A7A5C"/><path d="M32 14c-9.400 0-17 6.800-17 15.200 0 4.200 1.900 8 5 10.700L18.600 48l8.100-3.600c1.700.4 3.400.6 5.300.6 9.400 0 17-6.800 17-15.200S41.400 14 32 14z" fill="#fff"/><path d="m33.500 21-6.500 9.500h5l-1.500 7.500 7-10h-5.200z" fill="#FFB020"/></g><text x="96" y="372" font-family="Helvetica, Arial, sans-serif" font-size="84" font-weight="700" fill="#EAF3F0" letter-spacing="-2">${esc(name)}</text><text x="96" y="446" font-family="Helvetica, Arial, sans-serif" font-size="38" fill="#9DB8AF">WhatsApp for n8n and any backend.</text><text x="96" y="540" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#FFB020">Signed webhooks. Safety limits. One HTTP call to send.</text></svg>`;
}

function head({ title, description, path, req, type = 'website', jsonld = [], published, modified }) {
  const base = origin(req);
  const url = base + path;
  const fullTitle = path === '/' ? title : `${title} | ${NAME()}`;
  const og = `${base}/og.svg`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"/>
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}"/>
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1"/>
<link rel="canonical" href="${esc(url)}"/>
<meta name="color-scheme" content="light dark"/>
<meta name="theme-color" content="#F3F6F5" media="(prefers-color-scheme: light)"/>
<meta name="theme-color" content="#0A0E0D" media="(prefers-color-scheme: dark)"/>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"/>
<link rel="apple-touch-icon" href="/favicon.svg"/>
<link rel="manifest" href="/site.webmanifest"/>
<link rel="alternate" type="text/plain" href="/llms.txt" title="LLM summary"/>
<meta property="og:site_name" content="${esc(NAME())}"/>
<meta property="og:type" content="${type}"/>
<meta property="og:title" content="${esc(fullTitle)}"/>
<meta property="og:description" content="${esc(description)}"/>
<meta property="og:url" content="${esc(url)}"/>
<meta property="og:image" content="${esc(og)}"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta property="og:image:alt" content="${esc(NAME())}: WhatsApp for n8n and any backend"/>
${published ? `<meta property="article:published_time" content="${esc(published)}"/>\n` : ''}${modified ? `<meta property="article:modified_time" content="${esc(modified)}"/>\n` : ''}<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${esc(fullTitle)}"/>
<meta name="twitter:description" content="${esc(description)}"/>
<meta name="twitter:image" content="${esc(og)}"/>
<link rel="stylesheet" href="/assets/css/tokens.css?v=1.6.4"/>
<link rel="stylesheet" href="/assets/css/site.css?v=1.6.4"/>
<script src="/assets/js/site.js?v=1.6.4"></script>
${jsonld.map((o) => `<script type="application/ld+json">${ld(o)}</script>`).join('\n')}
</head>`;
}

function header(current) {
  const a = (href, label, cls = '') => `<a href="${href}"${current === href ? ' aria-current="page"' : ''}${cls ? ` class="${cls}"` : ''}>${label}</a>`;
  return `<body>
<a class="skip" href="#main">Skip to content</a>
<header class="hdr"><div class="wrap hdr-in">
  <a class="logo" href="/" aria-label="${esc(NAME())} home">${logoMark()}<span>${esc(NAME())}</span></a>
  <nav class="nav-links" aria-label="Main">
    ${a('/#features', 'Features', 'hide-sm')}${a('/#how', 'How it works', 'hide-sm')}${a('/blog', 'Blog')}${a('/about', 'About')}
  </nav>
</div></header>`;
}

function footer() {
  const year = new Date().getFullYear();
  return `<footer class="ftr"><div class="wrap">
  <div class="ftr-grid">
    <div><a class="logo" href="/">${logoMark()}<span>${esc(NAME())}</span></a><p style="margin-top:12px;max-width:26em">A WhatsApp gateway for n8n and any backend. Signed webhooks, a delivery queue and safety limits, on your own server.</p></div>
    <div><h4>Product</h4><ul><li><a href="/#features">Features</a></li><li><a href="/#how">How it works</a></li><li><a href="/#faq">FAQ</a></li></ul></div>
    <div><h4>Learn</h4><ul><li><a href="/blog">Blog</a></li><li><a href="/about">About</a></li><li><a href="/llms.txt">llms.txt</a></li><li><a href="/sitemap.xml">Sitemap</a></li></ul></div>
  </div>
  <p class="legal">&copy; ${year} ${esc(NAME())}. This is an independent project. It is not affiliated with, endorsed by or connected to WhatsApp or Meta. WhatsApp is a trademark of its owner. Automating a WhatsApp account can be against WhatsApp's terms and can get a number restricted; you are responsible for how you use it.</p>
</div></footer>
<script type="module" src="/assets/js/shared/feel.js?v=1.6.4"></script>
</body>
</html>`;
}

function page(opts, body) {
  return head(opts) + '\n' + header(opts.nav || opts.path) + `\n<main id="main">${body}</main>\n` + footer();
}

module.exports = { page, esc, origin, icon, logoSvg, ogSvg, NAME };
