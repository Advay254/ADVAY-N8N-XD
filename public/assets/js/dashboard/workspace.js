// The connection every workspace screen (Chats, Contacts, Groups, Status) acts
// on. The choice is kept in the page address (?c=name) and in browser storage,
// which is optional: everything works without it.

import { el, mount, emptyState, button, usageBar } from '../shared/ui.js';
import { api, conn } from './api.js';

const KEY = 'advix.activeConnection';

function readStored() { try { return window.localStorage.getItem(KEY) || ''; } catch { return ''; } }
function writeStored(v) { try { window.localStorage.setItem(KEY, v); } catch { /* storage is optional */ } }

// "#/chats/abc?c=name" -> { path: "/chats/abc", query: URLSearchParams }
export function parseHash() {
  const raw = (window.location.hash || '#/connections').slice(1) || '/connections';
  const q = raw.indexOf('?');
  return { path: q === -1 ? raw : raw.slice(0, q), query: new URLSearchParams(q === -1 ? '' : raw.slice(q + 1)) };
}

export function withConnection(path, name) {
  return `#${path}?c=${encodeURIComponent(name)}`;
}

let cached = [];
export function connections() { return cached; }

export async function loadConnections() {
  const d = await api.get('/sessions');
  cached = d.connections || [];
  return cached;
}

// Picks the connection: the address first, then the stored choice, then the
// first connected one, then the first one.
export function chooseName(list) {
  const names = list.map((c) => c.name);
  const fromUrl = parseHash().query.get('c');
  if (fromUrl && names.includes(fromUrl)) return fromUrl;
  const stored = readStored();
  if (stored && names.includes(stored)) return stored;
  const live = list.find((c) => c.status === 'connected');
  return (live || list[0] || {}).name || '';
}

// Remembers the choice and writes it into the address without adding a history step.
export function rememberChoice(name) {
  if (!name) return;
  writeStored(name);
  const { path, query } = parseHash();
  if (query.get('c') !== name) {
    query.set('c', name);
    try { window.history.replaceState(null, '', `#${path}?${query.toString()}`); } catch { /* ignore */ }
  }
}

// The top bar control. onChange is called after the choice changed.
export function buildSwitcher(onChange) {
  const select = el('select', { class: 'select', id: 'connSwitch', 'aria-label': 'Connection' });
  const wrap = el('div', { class: 'conn-switch' }, el('div', { class: 'select-wrap' }, select));
  select.addEventListener('change', () => {
    writeStored(select.value);
    const { path, query } = parseHash();
    query.set('c', select.value);
    try { window.history.replaceState(null, '', `#${path}?${query.toString()}`); } catch { /* ignore */ }
    onChange(select.value);
  });
  return { wrap, select };
}

export function paintSwitcher(select, list, active) {
  select.replaceChildren(...(list.length
    ? list.map((c) => el('option', { value: c.name, text: c.status === 'connected' ? c.name : `${c.name} (offline)` }))
    : [el('option', { value: '', text: 'No connections' })]));
  select.value = active || '';
  select.disabled = !list.length;
}

// Resolves the connection for a screen. Returns { name, row, list, blocker },
// where blocker is an empty state to show instead of the screen when there is
// no connection or the active one is not connected.
export async function openWorkspace(what) {
  const list = await loadConnections();
  const name = chooseName(list);
  const row = list.find((c) => c.name === name) || null;
  if (name) rememberChoice(name);
  let blocker = null;
  if (!list.length) {
    blocker = emptyState({
      iconName: 'plug', title: 'No connection yet',
      text: `Add a connection and link a WhatsApp number to use ${what}.`,
      action: button('Go to Connections', { kind: 'primary', icon: 'plus', onClick: () => { window.location.hash = '#/connections'; } }),
    });
  } else if (!row || row.status !== 'connected') {
    blocker = emptyState({
      iconName: 'plug', title: `${name} is not connected`,
      text: row && row.linkState !== 'linked'
        ? `This connection has no linked number yet. Link a number, then come back to ${what}.`
        : `${what.charAt(0).toUpperCase()}${what.slice(1)} needs a connected number. Open the connection to reconnect it, or pick another one from the top bar.`,
      action: button('Open connection', { kind: 'primary', icon: 'link', onClick: () => { window.location.hash = `#/connections/${encodeURIComponent(name)}`; } }),
    });
  }
  return { name, row, list, blocker };
}

export async function loadSafety(name) {
  try { return await api.get(conn(name, '/safety')); } catch { return null; }
}

// One usage bar from the safety data, or null when the numbers are not available.
export function usageFrom(safety, key, label) {
  const r = safety && safety.usage && safety.usage[key];
  if (!r || typeof r.limit !== 'number') return null;
  return usageBar({ name: label, used: r.used || 0, limit: r.limit, queued: r.queued || 0 });
}

export function historyNote() {
  return el('p', { class: 'fine-print', text: 'History is limited to what arrived since this connection started. Older messages are not loaded from WhatsApp.' });
}

export { mount };

// Calls `tick` every few seconds while the tab is visible, slows down when
// nothing changed (tick returns a signature string) and stops while the tab is
// hidden. Starts again, with an immediate tick, when the tab is shown.
export function createPoller(tick, { base = 5000, max = 20000 } = {}) {
  let timer = null, delay = base, last = null, running = false, busy = false;
  const schedule = () => { clearTimeout(timer); if (running && document.visibilityState === 'visible') timer = setTimeout(run, delay); };
  async function run() {
    if (busy) return schedule();
    busy = true;
    try {
      const sig = await tick();
      if (sig !== undefined && sig === last) delay = Math.min(max, Math.round(delay * 1.5)); else delay = base;
      last = sig;
    } catch { delay = Math.min(max, delay * 2); }
    busy = false;
    schedule();
  }
  const onVis = () => { if (document.visibilityState === 'visible') { delay = base; if (running) run(); } else clearTimeout(timer); };
  document.addEventListener('visibilitychange', onVis);
  return {
    start() { running = true; schedule(); },
    stop() { running = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); },
    reset() { delay = base; last = null; schedule(); },
  };
}

// Phone numbers typed one per line or separated by commas. Digits only after
// removing spaces, plus signs, dashes and brackets. Returns { list, bad }.
export function parseNumbers(text) {
  const list = [], bad = [];
  for (const part of String(text || '').split(/[\n,;]+/)) {
    const raw = part.trim();
    if (!raw) continue;
    const digits = raw.replace(/[\s\-().+]/g, '');
    if (/^\d{7,15}$/.test(digits)) { if (!list.includes(digits)) list.push(digits); } else bad.push(raw);
  }
  return { list, bad };
}
