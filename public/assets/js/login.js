// Sign-in page.

import { hydrate, icon } from './shared/icons.js';
import { el, banner, mount, withBusy } from './shared/ui.js';

const BASE = (document.querySelector('meta[name="advix-base"]') || {}).content || '';
hydrate(document);

const form = document.getElementById('loginForm');
const notice = document.getElementById('notice');
const formError = document.getElementById('formError');
const pw = document.getElementById('password');
const toggle = document.getElementById('pwToggle');
const submit = document.getElementById('submitBtn');

// Sent here after the 6 hour session ended.
if (new URLSearchParams(window.location.search).get('reason') === 'expired') {
  mount(notice, banner('info', 'Your session ended', 'Sessions last 6 hours. Sign in again to continue.'));
}

toggle.addEventListener('click', () => {
  const show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
  toggle.replaceChildren(icon(show ? 'eye-off' : 'eye'));
});

let lockTimer = null;
let locked = false;
function showError(message) { mount(formError, banner('danger', null, message)); }

// A locked address gets a message with a countdown.
function showLock(seconds) {
  clearInterval(lockTimer);
  let left = Math.max(1, Math.ceil(seconds));
  const text = el('span');
  mount(formError, banner('danger', 'Too many failed attempts', ''));
  const body = formError.querySelector('.banner-body');
  body.append(text);
  const paint = () => {
    const m = Math.floor(left / 60), s = left % 60;
    text.textContent = `This address is locked. Try again in ${m} minute${m === 1 ? '' : 's'} ${String(s).padStart(2, '0')} seconds.`;
  };
  paint();
  locked = true;
  submit.disabled = true;
  lockTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) { clearInterval(lockTimer); locked = false; mount(formError); submit.disabled = false; return; }
    paint();
  }, 1000);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  mount(formError);
  const username = document.getElementById('username').value.trim();
  if (!username || !pw.value) { showError('Enter your username and password.'); return; }
  await withBusy(submit, async () => {
    try {
      const r = await fetch(`${BASE}/auth/login`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-ADVIX-Admin': '1' },
        body: JSON.stringify({ username, password: pw.value }),
      });
      let d = null;
      try { d = await r.json(); } catch { /* not JSON */ }
      if (d && d.success) { window.location.href = `${BASE}/dashboard`; return; }
      const retry = Number(r.headers.get('Retry-After'));
      if (r.status === 429 && retry > 0 && /locked|too many failed/i.test((d && d.error) || '')) { showLock(retry); return; }
      showError((d && d.error) || 'Sign in failed. Try again.');
    } catch {
      showError('Could not reach the server. Check the connection and try again.');
    }
  });
  if (locked) submit.disabled = true;
});
