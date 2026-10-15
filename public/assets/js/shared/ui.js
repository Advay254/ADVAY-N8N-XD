// Shared UI helpers and component builders. Every screen builds its markup with
// these. All text is inserted as text (textContent), never as HTML.

import { icon } from './icons.js';

// ---------- Tiny DOM helper ----------
// el('div', { class: 'card', onclick: fn, 'aria-label': 'x' }, child, 'text', ...)
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
  }
  append(node, children);
  return node;
}
export function append(node, children) {
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}
export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
export function mount(node, ...children) { clear(node); return append(node, children); }

let uid = 0;
export function nextId(prefix) { uid += 1; return `${prefix || 'id'}-${uid}`; }

// ---------- Formatting ----------
export function fmtDateTime(value) {
  if (!value) return 'Not available';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'Not available' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
export function fmtTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
export function fmtRelative(value) {
  if (!value) return '';
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  const abs = Math.abs(s);
  const unit = abs < 60 ? [abs, 'second'] : abs < 3600 ? [Math.round(abs / 60), 'minute'] : abs < 86400 ? [Math.round(abs / 3600), 'hour'] : [Math.round(abs / 86400), 'day'];
  const text = `${unit[0]} ${unit[1]}${unit[0] === 1 ? '' : 's'}`;
  return s >= 0 ? `${text} ago` : `in ${text}`;
}
export function fmtUntil(value) {
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return '';
  const ms = t - Date.now();
  if (ms <= 0) return 'now';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} hour${h === 1 ? '' : 's'} ${m} minutes` : `${h} hour${h === 1 ? '' : 's'}`;
}
export function hostOf(url) {
  if (!url) return '';
  try { return new URL(url).host; } catch { return ''; }
}

// ---------- Copy ----------
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const ta = el('textarea', { 'aria-hidden': 'true', tabindex: '-1' });
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0'; ta.style.top = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

// A button that copies `getText()` and briefly shows a check mark.
export function copyButton(getText, label) {
  const btn = el('button', { type: 'button', class: 'btn btn-secondary btn-icon', 'aria-label': label || 'Copy' }, icon('copy'));
  btn.addEventListener('click', async () => {
    const ok = await copyText(typeof getText === 'function' ? getText() : String(getText));
    btn.replaceChildren(icon(ok ? 'check' : 'circle-alert'));
    toast(ok ? 'Copied to the clipboard.' : 'Copy did not work. Select the text and copy it by hand.', ok ? 'success' : 'error');
    setTimeout(() => btn.replaceChildren(icon('copy')), 1600);
  });
  return btn;
}

// ---------- Button loading state ----------
export async function withBusy(btn, work) {
  if (!btn || btn.dataset.busy === '1') return undefined;
  btn.dataset.busy = '1';
  btn.classList.add('is-loading');
  btn.setAttribute('aria-busy', 'true');
  btn.disabled = true;
  try { return await work(); }
  finally {
    btn.dataset.busy = '0';
    btn.classList.remove('is-loading');
    btn.removeAttribute('aria-busy');
    btn.disabled = false;
  }
}

export function button(label, opts) {
  const o = opts || {};
  const cls = ['btn', `btn-${o.kind || 'secondary'}`, o.small ? 'btn-sm' : '', o.block ? 'btn-block' : '', o.iconOnly ? 'btn-icon' : '', o.class || ''].filter(Boolean).join(' ');
  const b = el('button', { type: o.type || 'button', class: cls, 'aria-label': o.iconOnly ? label : undefined, disabled: o.disabled });
  if (o.icon) b.append(icon(o.icon));
  if (!o.iconOnly) b.append(el('span', { text: label }));
  if (o.onClick) b.addEventListener('click', (e) => o.onClick(e, b));
  return b;
}

// ---------- Toast ----------
function toastRoot() {
  let root = document.getElementById('toasts');
  if (!root) {
    root = el('div', { id: 'toasts', class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(root);
  }
  return root;
}
export function toast(message, kind) {
  const k = kind === 'error' ? 'error' : 'success';
  const node = el('div', { class: `toast toast-${k}` }, icon(k === 'error' ? 'circle-alert' : 'circle-check'), el('span', { text: message }));
  const root = toastRoot();
  root.append(node);
  while (root.children.length > 3) root.removeChild(root.firstChild);
  setTimeout(() => node.remove(), k === 'error' ? 6000 : 3500);
}

// ---------- Modal and confirm dialog ----------
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// openModal({ title, body (Node), footer (Node[]), wide, dismissible }) -> { close, node }
export function openModal(opts) {
  const o = opts || {};
  const previous = document.activeElement;
  const titleId = nextId('modal-title');
  let dismissible = o.dismissible !== false;
  const closeBtn = button('Close', { kind: 'ghost', iconOnly: true, icon: 'x' });
  closeBtn.hidden = !dismissible;
  const modal = el('div', { class: `modal${o.wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' },
    el('div', { class: 'modal-head' }, el('h2', { class: 'modal-title', id: titleId, text: o.title || '' }), closeBtn),
    o.body,
    o.footer && o.footer.length ? el('div', { class: 'modal-foot' }, o.footer) : null);
  const layer = el('div', { class: 'modal-layer' }, modal);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    layer.remove();
    document.body.style.overflow = '';
    if (previous && previous.focus) previous.focus();
    if (o.onClose) o.onClose();
  }
  function onKey(e) {
    if (e.key === 'Escape' && dismissible) { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const items = Array.from(modal.querySelectorAll(FOCUSABLE)).filter((n) => n.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  closeBtn.addEventListener('click', close);
  layer.addEventListener('mousedown', (e) => { if (dismissible && e.target === layer) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(layer);
  document.body.style.overflow = 'hidden';
  const firstField = modal.querySelector('input, select, textarea') || modal.querySelector('.modal-foot .btn-primary, .modal-foot .btn-danger') || modal;
  firstField.focus();
  function setDismissible(v) { dismissible = !!v; closeBtn.hidden = !dismissible; }
  return { close, node: modal, setDismissible };
}

// Confirm dialog. With `typeToConfirm` the person must type that exact text.
// Resolves true when confirmed, false otherwise.
export function confirmDialog(opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let input = null;
    const body = el('div', { class: 'stack' }, el('p', { text: o.message || '' }));
    const confirmBtn = button(o.confirmLabel || 'Confirm', { kind: o.danger ? 'danger' : 'primary', disabled: !!o.typeToConfirm });
    if (o.typeToConfirm) {
      const id = nextId('confirm');
      input = el('input', { class: 'input', id, type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
      input.addEventListener('input', () => { confirmBtn.disabled = input.value.trim() !== o.typeToConfirm; });
      body.append(el('div', { class: 'field' }, el('label', { class: 'label', for: id, text: `Type ${o.typeToConfirm} to confirm` }), input));
    }
    const cancelBtn = button('Cancel', { kind: 'secondary' });
    const m = openModal({ title: o.title || 'Are you sure?', body, footer: [cancelBtn, confirmBtn], onClose: () => done(false) });
    cancelBtn.addEventListener('click', () => { done(false); m.close(); });
    confirmBtn.addEventListener('click', () => { done(true); m.close(); });
  });
}

// ---------- Drawer controller (used for the navigation drawer) ----------
export function createDrawer({ panel, scrim, openClass }) {
  const cls = openClass || 'is-open';
  let lastFocus = null;
  function isOpen() { return panel.classList.contains(cls); }
  function open() {
    lastFocus = document.activeElement;
    panel.classList.add(cls); scrim.classList.add(cls);
    document.addEventListener('keydown', onKey);
    const first = panel.querySelector(FOCUSABLE);
    if (first) first.focus();
  }
  function close(restoreFocus) {
    if (!isOpen()) return;
    panel.classList.remove(cls); scrim.classList.remove(cls);
    document.removeEventListener('keydown', onKey);
    if (restoreFocus !== false && lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  scrim.addEventListener('click', () => close());
  return { open, close, isOpen };
}

// ---------- Components ----------
export function badge(text, kind) { return el('span', { class: `badge badge-${kind || 'neutral'}`, text }); }

const CONNECTION_STATUS = {
  connected: ['Connected', 'success'],
  connecting: ['Connecting', 'info'],
  standby: ['Standby', 'info'],
  disconnected: ['Disconnected', 'neutral'],
  logged_out: ['Logged out', 'warning'],
};
export function statusBadge(status, paused) {
  if (paused) return badge('Protected pause', 'danger');
  const m = CONNECTION_STATUS[status] || [String(status || 'Unknown'), 'neutral'];
  return badge(m[0], m[1]);
}

const HEALTH = { good: ['Health good', 'good', 'shield-check'], caution: ['Health caution', 'caution', 'alert-triangle'], serious: ['Health serious', 'serious', 'alert-triangle'] };
export function healthChip(rating) {
  const m = HEALTH[rating];
  if (!m) return el('span', { class: 'chip chip-neutral' }, icon('shield'), 'Health unknown');
  return el('span', { class: `chip chip-${m[1]}` }, icon(m[2]), m[0]);
}

export function banner(kind, title, body, actions) {
  const ic = { info: 'info', warning: 'alert-triangle', danger: 'circle-alert', success: 'circle-check' }[kind] || 'info';
  return el('div', { class: `banner banner-${kind}`, role: kind === 'danger' ? 'alert' : 'status' }, icon(ic),
    el('div', { class: 'banner-body' }, title ? el('div', { class: 'banner-title', text: title }) : null, body ? el('div', { text: body }) : null),
    actions || null);
}

export function emptyState({ iconName, title, text, action }) {
  return el('div', { class: 'empty' },
    el('div', { class: 'empty-icon' }, icon(iconName || 'inbox')),
    el('div', { class: 'empty-title', text: title }),
    text ? el('p', { class: 'empty-text', text }) : null,
    action || null);
}

export function skeletonCards(n) {
  return el('div', { class: 'grid grid-cards', 'aria-busy': 'true', 'aria-label': 'Loading' },
    Array.from({ length: n || 3 }, () => el('div', { class: 'skeleton skeleton-card' })));
}
export function skeletonLines(n) {
  return el('div', { class: 'stack-sm', 'aria-busy': 'true', 'aria-label': 'Loading' },
    Array.from({ length: n || 4 }, () => el('div', { class: 'skeleton skeleton-line' })));
}

export function errorState(message, onRetry) {
  return emptyState({
    iconName: 'circle-alert', title: 'Something went wrong', text: message || 'The request failed.',
    action: onRetry ? button('Try again', { kind: 'secondary', icon: 'refresh', onClick: onRetry }) : null,
  });
}

export function pageHeader({ title, sub, actions, back }) {
  return el('div', null,
    back ? el('a', { class: 'crumb', href: back.href }, icon('chevron-left'), back.label) : null,
    el('div', { class: 'page-header' },
      el('div', null, el('h1', { text: title }), sub ? el('p', { class: 'sub', text: sub }) : null),
      actions && actions.length ? el('div', { class: 'actions' }, actions) : null));
}

export function card({ title, sub, actions, flush, body }) {
  return el('section', { class: `card${flush ? ' card-flush' : ''}` },
    title ? el('div', { class: 'card-head' }, el('div', null, el('h2', { class: 'card-title', text: title }), sub ? el('p', { class: 'card-sub', text: sub }) : null), actions || null) : null,
    body);
}

export function statTile(label, value, note) {
  return el('div', { class: 'stat' }, el('div', { class: 'stat-label', text: label }), el('div', { class: 'stat-value', text: value }), note ? el('div', { class: 'stat-note', text: note }) : null);
}

export function kvList(rows) {
  return el('dl', { class: 'kv' }, rows.map(([k, v]) => el('div', { class: 'kv-row' }, el('dt', { class: 'kv-key', text: k }), el('dd', { class: 'kv-val' }, v instanceof Node ? v : String(v)))));
}

// A labelled text input. Returns { field, input, setError(msg) }.
export function textField({ label, id, type, value, placeholder, help, autocomplete, inputmode, maxlength, min, max, required }) {
  const fid = id || nextId('f');
  const input = el('input', { class: 'input', id: fid, type: type || 'text', value: value === undefined || value === null ? '' : String(value), placeholder, autocomplete: autocomplete || 'off', inputmode, maxlength, min, max, required, spellcheck: 'false', autocapitalize: 'off' });
  const err = el('div', { class: 'error-text', id: `${fid}-err`, hidden: true });
  const field = el('div', { class: 'field' }, el('label', { class: 'label', for: fid, text: label }), input, help ? el('div', { class: 'help', id: `${fid}-help`, text: help }) : null, err);
  input.setAttribute('aria-describedby', [help ? `${fid}-help` : '', `${fid}-err`].filter(Boolean).join(' '));
  function setError(msg) {
    err.textContent = msg || ''; err.hidden = !msg;
    field.classList.toggle('has-error', !!msg);
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  input.addEventListener('input', () => setError(''));
  return { field, input, setError };
}

export function textareaField({ label, id, value, placeholder, help, rows }) {
  const fid = id || nextId('f');
  const input = el('textarea', { class: 'textarea', id: fid, placeholder, rows: rows || 4, spellcheck: 'false' });
  input.value = value || '';
  const err = el('div', { class: 'error-text', id: `${fid}-err`, hidden: true });
  const field = el('div', { class: 'field' }, el('label', { class: 'label', for: fid, text: label }), input, help ? el('div', { class: 'help', text: help }) : null, err);
  function setError(msg) { err.textContent = msg || ''; err.hidden = !msg; field.classList.toggle('has-error', !!msg); }
  input.addEventListener('input', () => setError(''));
  return { field, input, setError };
}

export function selectField({ label, id, options, value, help }) {
  const fid = id || nextId('f');
  const select = el('select', { class: 'select', id: fid }, options.map(([v, t]) => el('option', { value: v, text: t })));
  select.value = value;
  return { field: el('div', { class: 'field' }, el('label', { class: 'label', for: fid, text: label }), el('div', { class: 'select-wrap' }, select, icon('chevron-down')), help ? el('div', { class: 'help', text: help }) : null), select };
}

export function switchRow({ title, help, checked, id, onChange }) {
  const fid = id || nextId('sw');
  const input = el('input', { type: 'checkbox', id: fid, role: 'switch' });
  input.checked = !!checked;
  if (onChange) input.addEventListener('change', () => onChange(input.checked));
  const row = el('div', { class: 'switch-row' },
    el('label', { class: 'switch-text', for: fid }, el('div', { class: 'switch-title', text: title }), help ? el('div', { class: 'switch-help', text: help }) : null),
    el('span', { class: 'switch' }, input, el('span', { class: 'track' })));
  return { row, input };
}

export function checkRow({ text, id }) {
  const fid = id || nextId('ck');
  const input = el('input', { type: 'checkbox', id: fid });
  return { row: el('label', { class: 'check', for: fid }, input, el('span', { class: 'check-text', text })), input };
}

export function inputCopy({ label, value, id }) {
  const fid = id || nextId('ic');
  const input = el('input', { class: 'input', id: fid, type: 'text', readonly: true, value });
  return el('div', { class: 'field' }, el('label', { class: 'label', for: fid, text: label }), el('div', { class: 'input-copy' }, input, copyButton(() => input.value, `Copy ${label}`)));
}

// One value shown once, with a warning. Used for API keys and signing secrets.
export function keyReveal({ label, value }) {
  const fid = nextId('key');
  const input = el('input', { class: 'input', id: fid, type: 'text', readonly: true, value });
  input.addEventListener('focus', () => input.select());
  return el('div', { class: 'reveal' }, el('label', { class: 'reveal-label', for: fid, text: label }), el('div', { class: 'input-copy' }, input, copyButton(() => value, `Copy ${label}`)));
}

export function codeBlock(text, label) {
  return el('div', null,
    label ? el('div', { class: 'code-label', text: label }) : null,
    el('div', { class: 'code' }, el('pre', null, el('code', { text })), (() => { const b = copyButton(() => text, `Copy ${label || 'code'}`); b.className = 'btn btn-ghost btn-icon code-copy'; return b; })()));
}

export function usageBar({ name, used, limit, queued, note }) {
  const pct = limit > 0 ? Math.min(1, used / limit) : 0;
  const on = Math.round(pct * 20);
  const cls = pct >= 1 ? ' is-full' : pct >= 0.8 ? ' is-warn' : '';
  const bar = el('div', { class: 'usage-bar', role: 'img', 'aria-label': `${used} of ${limit} used` }, Array.from({ length: 20 }, (_, i) => el('span', { class: i < on ? 'on' : '' })));
  return el('div', { class: `usage${cls}` },
    el('div', { class: 'usage-top' }, el('span', { class: 'usage-name', text: name }), el('span', { class: 'usage-num', text: `${used} of ${limit}` })),
    bar,
    queued ? el('div', { class: 'usage-queued', text: `${queued} waiting in the queue` }) : null,
    note ? el('div', { class: 'usage-queued', text: note }) : null);
}

export function progressBar(fraction, label) {
  const inner = el('span');
  inner.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
  return el('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(fraction * 100)), 'aria-label': label || 'Progress' }, inner);
}

export function stepper(labels, current) {
  const out = [];
  labels.forEach((l, i) => {
    const state = i < current ? 'is-done' : i === current ? 'is-current' : '';
    out.push(el('div', { class: `step ${state}`, 'aria-current': i === current ? 'step' : undefined },
      el('span', { class: 'step-dot' }, i < current ? icon('check') : String(i + 1)), el('span', { class: 'step-label', text: l })));
    if (i < labels.length - 1) out.push(el('div', { class: `step-line${i < current ? ' is-done' : ''}` }));
  });
  return el('div', { class: 'stepper', role: 'list', 'aria-label': 'Progress' }, out);
}

// Tabs. items: [{ id, label }]. onSelect(id) is called on click and arrow keys.
export function tabs(items, activeId, onSelect) {
  const bar = el('div', { class: 'tabs', role: 'tablist' });
  const buttons = items.map((it) => {
    const b = el('button', { class: 'tab', type: 'button', role: 'tab', id: `tab-${it.id}`, 'aria-selected': it.id === activeId ? 'true' : 'false', 'aria-controls': 'tabpanel', tabindex: it.id === activeId ? '0' : '-1', text: it.label });
    b.addEventListener('click', () => onSelect(it.id));
    return b;
  });
  buttons.forEach((b) => bar.append(b));
  bar.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (i < 0) return;
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = buttons.length - 1;
    if (n >= 0) { e.preventDefault(); buttons[n].focus(); onSelect(items[n].id); }
  });
  return bar;
}

// Table that turns into stacked cards below 640px. columns: [{ key, label, render? }]
export function dataTable(columns, rows) {
  const head = el('thead', null, el('tr', null, columns.map((c) => el('th', { scope: 'col', text: c.label }))));
  const body = el('tbody', null, rows.map((r) => el('tr', null, columns.map((c) => {
    const v = c.render ? c.render(r) : r[c.key];
    return el('td', { 'data-label': c.label }, v instanceof Node ? v : (v === undefined || v === null ? '' : String(v)));
  }))));
  return el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, head, body));
}

// ---------- Components added for the workspace screens ----------

// Round avatar with the first letters of a name (or the last digits of a number).
export function avatarInitials(name, large) {
  const clean = String(name || '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  let text = '?';
  if (parts.length > 1) text = (parts[0][0] + parts[1][0]).toUpperCase();
  else if (parts.length === 1) text = /^\d+$/.test(parts[0]) ? parts[0].slice(-2) : parts[0].slice(0, 2).toUpperCase();
  return el('span', { class: `avatar${large ? ' avatar-lg' : ''}`, 'aria-hidden': 'true', text });
}

// Search field with a magnifier. onInput fires after a short pause in typing.
export function searchBox({ label, placeholder, onInput, delay }) {
  const fid = nextId('search');
  const input = el('input', { class: 'input', id: fid, type: 'search', placeholder: placeholder || 'Search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': label || 'Search' });
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (onInput) onInput(input.value.trim()); }, delay === undefined ? 250 : delay);
  });
  return { node: el('div', { class: 'search' }, icon('search'), input), input };
}

// A row of filter chips. items: [{ id, label }]. Calls onSelect(id).
export function filterChips(items, activeId, onSelect, label) {
  const group = el('div', { class: 'cluster', role: 'group', 'aria-label': label || 'Filter' });
  const buttons = items.map((it) => {
    const b = el('button', { type: 'button', class: `chip chip-btn${it.id === activeId ? ' is-active' : ''}`, 'aria-pressed': it.id === activeId ? 'true' : 'false', text: it.label });
    b.addEventListener('click', () => {
      buttons.forEach((x) => { const on = x === b; x.classList.toggle('is-active', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
      onSelect(it.id);
    });
    return b;
  });
  buttons.forEach((b) => group.append(b));
  return group;
}

// A small menu opened from a "more" button. items: [{ label, icon, onClick, danger }].
export function actionMenu({ label, items }) {
  const btn = el('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': label || 'Actions' }, icon('more-vertical'));
  const panel = el('div', { class: 'menu-panel', hidden: true });
  const root = el('div', { class: 'menu' }, btn, panel);
  function set(open) { panel.hidden = !open; btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  items.filter((i) => !i.hidden).forEach((i) => {
    const b = el('button', { class: `menu-item${i.danger ? ' menu-item-danger' : ''}`, type: 'button' }, i.icon ? icon(i.icon) : null, i.label);
    b.addEventListener('click', () => { set(false); i.onClick(); });
    panel.append(b);
  });
  btn.addEventListener('click', (e) => { e.stopPropagation(); set(panel.hidden); });
  document.addEventListener('click', (e) => { if (!panel.hidden && !root.contains(e.target)) set(false); });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { set(false); btn.focus(); } });
  return root;
}

// Previous and next buttons with a "Showing a to b of n" line.
export function pager({ total, offset, limit, onPage }) {
  const from = total ? offset + 1 : 0;
  const to = Math.min(total, offset + limit);
  const prev = button('Previous', { kind: 'secondary', small: true, icon: 'chevron-left', disabled: offset <= 0, onClick: () => onPage(Math.max(0, offset - limit)) });
  const next = button('Next', { kind: 'secondary', small: true, disabled: offset + limit >= total, onClick: () => onPage(offset + limit) });
  next.append(icon('chevron-right'));
  return el('div', { class: 'cluster-between pager' }, el('span', { class: 'help', text: `Showing ${from} to ${to} of ${total}` }), el('div', { class: 'cluster' }, prev, next));
}

// 90 -> "2 minutes", 3 -> "3 seconds".
export function fmtWait(seconds) {
  const s = Math.max(1, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} hour${h === 1 ? '' : 's'} ${r} minutes` : `${h} hour${h === 1 ? '' : 's'}`;
}

// Runs an action that goes through the safety engine and turns the answer into
// { kind: 'sent' | 'queued' | 'refused' | 'error', ... } for safetyResult().
export async function runSafe(work) {
  try {
    const d = await work();
    if (d && d.queued) return { kind: 'queued', reason: d.reason || '', waitSeconds: d.estimatedWaitSeconds || 0, data: d };
    return { kind: 'sent', data: d };
  } catch (err) {
    const data = err && err.data;
    if (data && data.rule) return { kind: 'refused', message: err.message, retrySeconds: data.retryAfterSeconds || 0, rule: data.rule, error: err };
    return { kind: 'error', message: err && err.message ? err.message : 'Something went wrong.', error: err };
  }
}

// The plain-words result of a send: sent, queued (with the reason and the
// expected wait) or refused (with the reason and when to retry).
export function safetyResult(o) {
  if (o.kind === 'sent') return banner('success', 'Sent', 'It went out at a human-like pace, inside this number\'s safety limits.');
  if (o.kind === 'queued') {
    const why = o.reason ? `${o.reason} ` : '';
    return banner('info', 'Queued', `${why}Expected wait: about ${fmtWait(o.waitSeconds)}. The outcome shows in Activity.`);
  }
  if (o.kind === 'refused') {
    const retry = o.retrySeconds ? ` You can try again in about ${fmtWait(o.retrySeconds)}.` : '';
    return banner('warning', 'Not sent', `${o.message}${retry}`);
  }
  return banner('danger', 'Could not complete', o.message);
}
