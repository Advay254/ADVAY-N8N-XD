// Dashboard entry: builds the shell (sidebar, topbar, banners), runs the
// hash router and mounts one screen at a time.

import { el, mount, clear, createDrawer, banner, errorState, skeletonLines } from '../shared/ui.js';
import { icon, hydrate } from '../shared/icons.js';
import { BASE, goToLogin, errorMessage } from './api.js';
import { renderConnections } from './connections.js';
import { renderDetail } from './detail.js';
import { renderSettings } from './settings.js';
import { renderAccount } from './account.js';
import { renderChats } from './chats.js';
import { renderContacts } from './contacts.js';
import { renderGroups } from './groups.js';
import { renderGroupDetail } from './groupDetail.js';
import { renderStatus } from './status.js';
import { renderViewOnce } from './viewonce.js';
import { renderApiRef } from './apiRefMore.js';
import { renderSafetyGuide } from './safetyGuide.js';
import { parseHash, buildSwitcher, paintSwitcher, connections, chooseName } from './workspace.js';

const PRODUCT = (document.querySelector('meta[name="advix-product"]') || {}).content || 'ADVIX-MD';

// To add a screen to the navigation, add one entry here and one route below.
const NAV = [
  { id: 'connections', label: 'Connections', icon: 'link', href: '#/connections' },
  { id: 'chats', label: 'Chats', icon: 'message-circle', href: '#/chats' },
  { id: 'contacts', label: 'Contacts', icon: 'contact', href: '#/contacts' },
  { id: 'groups', label: 'Groups', icon: 'users', href: '#/groups' },
  { id: 'status', label: 'Status', icon: 'circle-dashed', href: '#/status' },
  { id: 'viewonce', label: 'View once', icon: 'eye', href: '#/view-once' },
  { id: 'apiref', label: 'API reference', icon: 'code', href: '#/api' },
  { id: 'safety', label: 'Safety guide', icon: 'shield-check', href: '#/safety-guide' },
  { id: 'settings', label: 'Settings', icon: 'settings', href: '#/settings' },
  { id: 'account', label: 'Account', icon: 'user', href: '#/account' },
];

const ROUTES = [
  { id: 'connections', title: 'Connections', pattern: /^\/connections\/?$/, render: () => renderConnections() },
  { id: 'connections', title: 'Connection', pattern: /^\/connections\/([^/]+)(?:\/([a-z]+))?\/?$/, render: (m) => renderDetail(decodeURIComponent(m[1]), m[2]) },
  { id: 'chats', title: 'Chats', workspace: true, pattern: /^\/chats(?:\/([^/]+))?\/?$/, render: (m) => renderChats(m[1] ? decodeURIComponent(m[1]) : '') },
  { id: 'contacts', title: 'Contacts', workspace: true, pattern: /^\/contacts\/?$/, render: () => renderContacts() },
  { id: 'groups', title: 'Group', workspace: true, pattern: /^\/groups\/([^/]+)\/?$/, render: (m) => renderGroupDetail(decodeURIComponent(m[1])) },
  { id: 'groups', title: 'Groups', workspace: true, pattern: /^\/groups\/?$/, render: () => renderGroups() },
  { id: 'status', title: 'Status', workspace: true, pattern: /^\/status(?:\/([a-z]+))?\/?$/, render: (m) => renderStatus(m[1]) },
  { id: 'viewonce', title: 'View once', workspace: true, pattern: /^\/view-once(?:\/([a-z]+))?\/?$/, render: (m) => renderViewOnce(m[1]) },
  { id: 'apiref', title: 'API reference', pattern: /^\/api\/?$/, render: () => renderApiRef() },
  { id: 'safety', title: 'Safety guide', pattern: /^\/safety-guide\/?$/, render: () => renderSafetyGuide() },
  { id: 'settings', title: 'Settings', pattern: /^\/settings\/?$/, render: () => renderSettings() },
  { id: 'account', title: 'Account', pattern: /^\/account\/?$/, render: () => renderAccount() },
];

const shell = {};
let current = null;      // the mounted screen { destroy? }
let token = 0;           // guards against a slow screen finishing after navigation

function buildShell() {
  const app = document.getElementById('app');
  const navItems = NAV.map((n) => el('a', { class: 'nav-item', href: n.href, 'data-nav': n.id }, icon(n.icon), el('span', { class: 'nav-label', text: n.label })));
  const sidebar = el('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Main' },
    el('a', { class: 'brand', href: '#/connections', 'aria-label': `${PRODUCT} home` },
      el('span', { class: 'brand-mark' }, icon('message-circle')), el('span', { class: 'brand-text', text: PRODUCT })),
    el('nav', { class: 'nav', 'aria-label': 'Primary' }, navItems),
    el('div', { class: 'sidebar-foot', text: `${PRODUCT} gateway` }));
  const scrim = el('div', { class: 'scrim', id: 'navScrim' });

  const menuBtn = el('button', { class: 'btn btn-ghost btn-icon menu-btn', type: 'button', 'aria-label': 'Open menu', 'aria-controls': 'sidebar', 'aria-expanded': 'false' }, icon('menu'));
  const title = el('div', { class: 'topbar-title', id: 'topbarTitle', role: 'heading', 'aria-level': '2' });
  const statusChip = el('span', { class: 'chip chip-neutral', id: 'dbChip' }, icon('database'), el('span', { class: 'topbar-status-text', text: 'Checking' }));

  const accountBtn = el('button', { class: 'btn btn-ghost btn-icon', type: 'button', id: 'accountBtn', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': 'Account menu' }, el('span', { class: 'avatar', text: 'A' }));
  const panel = el('div', { class: 'menu-panel', id: 'accountPanel', hidden: true },
    el('div', { class: 'menu-head' }, 'Signed in as', el('strong', { id: 'menuName', text: '' })),
    el('a', { class: 'menu-item', href: '#/account' }, icon('user'), 'Account'),
    el('button', { class: 'menu-item', type: 'button', id: 'signOutBtn' }, icon('log-out'), 'Sign out'));
  const menu = el('div', { class: 'menu' }, accountBtn, panel);

  const sw = buildSwitcher(() => route());
  const topbar = el('header', { class: 'topbar' }, menuBtn, title, sw.wrap, el('div', { class: 'topbar-actions' }, statusChip, menu));
  const bannerZone = el('div', { class: 'banner-zone', id: 'bannerZone' });
  const content = el('main', { class: 'content', id: 'main', tabindex: '-1' });

  mount(app, sidebar, scrim, el('div', { class: 'main' }, topbar, bannerZone, content));
  Object.assign(shell, { topbar, switcher: sw.select, sidebar, scrim, menuBtn, title, statusChip, accountBtn, panel, bannerZone, content, navItems });

  const drawer = createDrawer({ panel: sidebar, scrim });
  menuBtn.addEventListener('click', () => { drawer.open(); menuBtn.setAttribute('aria-expanded', 'true'); });
  const closeDrawer = () => { drawer.close(false); menuBtn.setAttribute('aria-expanded', 'false'); };
  scrim.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  navItems.forEach((a) => a.addEventListener('click', closeDrawer));
  shell.closeDrawer = closeDrawer;
  window.matchMedia('(min-width: 768px)').addEventListener('change', closeDrawer);

  // Account menu
  function setMenu(open) { panel.hidden = !open; accountBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  accountBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(panel.hidden); });
  document.addEventListener('click', (e) => { if (!panel.hidden && !menu.contains(e.target)) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { setMenu(false); accountBtn.focus(); } });
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  panel.querySelector('#signOutBtn').addEventListener('click', signOut);
}

async function signOut() {
  try { await fetch(`${BASE}/auth/logout`, { method: 'POST', credentials: 'same-origin', headers: { 'X-ADVIX-Admin': '1' } }); } catch { /* leave anyway */ }
  goToLogin(false);
}

// ---------- Health: topbar chip and the persistent banner ----------
function paintHealth(h) {
  const db = h && h.database ? h.database : null;
  const chip = shell.statusChip;
  const text = chip.querySelector('.topbar-status-text');
  chip.className = 'chip';
  if (!db) { chip.classList.add('chip-neutral'); text.textContent = 'Server unreachable'; }
  else if (db.state === 'ready') { chip.classList.add('chip-good'); text.textContent = db.slow ? 'Database slow' : 'Database ready'; if (db.slow) { chip.className = 'chip chip-caution'; } }
  else if (db.state === 'connecting') { chip.classList.add('chip-info'); text.textContent = 'Database connecting'; }
  else { chip.classList.add('chip-serious'); text.textContent = 'Database failing'; }
  chip.setAttribute('title', db && db.reason ? db.reason : '');

  clear(shell.bannerZone);
  if (!db) shell.bannerZone.append(banner('danger', 'The server cannot be reached', 'Checking again shortly.'));
  else if (db.state === 'failing') shell.bannerZone.append(banner('danger', 'The database is not available', db.reason || 'The server keeps retrying. Connection changes are blocked until it is back.'));
  else if (db.state === 'connecting') shell.bannerZone.append(banner('info', 'Connecting to the database', 'This usually takes a few seconds after a restart.'));
}
async function pollHealth() {
  try { paintHealth(await fetch('/health', { cache: 'no-store' }).then((r) => r.json())); }
  catch { paintHealth(null); }
}

// ---------- Router ----------
function setTitle(text) {
  shell.title.textContent = text;
  document.title = `${text} | ${PRODUCT}`;
}
function markNav(id) {
  shell.navItems.forEach((a) => {
    if (a.getAttribute('data-nav') === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

async function route() {
  const path = parseHash().path;
  const my = ++token;
  if (current && current.destroy) { try { current.destroy(); } catch { /* ignore */ } }
  current = null;
  let match = null, r = null;
  for (const candidate of ROUTES) { const m = candidate.pattern.exec(path); if (m) { match = m; r = candidate; break; } }
  if (!r) { window.location.hash = '#/connections'; return; }
  markNav(r.id);
  setTitle(r.title);
  shell.topbar.classList.toggle('has-switch', !!r.workspace);
  if (r.workspace) paintSwitcher(shell.switcher, connections(), chooseName(connections()));
  mount(shell.content, skeletonLines(5));
  try {
    const screen = await r.render(match);
    if (my !== token) { if (screen && screen.destroy) screen.destroy(); return; }
    current = screen;
    if (screen.title) setTitle(screen.title);
    mount(shell.content, screen.node);
    if (r.workspace) paintSwitcher(shell.switcher, connections(), chooseName(connections()));
    hydrate(shell.content);
    shell.content.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (err) {
    if (my !== token) return;
    mount(shell.content, errorState(errorMessage(err), route));
  }
}

async function loadMe() {
  try {
    const me = await fetch(`${BASE}/auth/status`, { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json());
    if (!me.authenticated) { goToLogin(true); return null; }
    const name = me.username || 'Admin';
    shell.panel.querySelector('#menuName').textContent = name;
    shell.accountBtn.querySelector('.avatar').textContent = name.slice(0, 1).toUpperCase();
    window.__me = me;
    return me;
  } catch { return null; }
}

export function navigate(hash) { window.location.hash = hash; }

buildShell();
const skip = el('a', { class: 'skip-link', href: '#main', text: 'Skip to content' });
document.body.prepend(skip);
await loadMe();
pollHealth();
setInterval(pollHealth, 30000);
window.addEventListener('hashchange', route);
route();
