'use strict';
/* Login page behavior (moved out of the HTML so no inline script is needed). */

const BASE = (document.querySelector('meta[name="advix-base"]') || {}).content || '';

const form = document.getElementById('loginForm');
const errAlert = document.getElementById('errAlert');
const errText = document.getElementById('errText');
const submitBtn = document.getElementById('submitBtn');
const submitLbl = document.getElementById('submitLbl');
const spinner = document.getElementById('spinner');
const pwToggle = document.getElementById('pwToggle');
const pwInput = document.getElementById('password');

function showError(message) {
  errText.textContent = message;
  errAlert.classList.add('show');
}

// Sent here after a session ended (6 hours) or was signed out elsewhere.
if (new URLSearchParams(window.location.search).get('reason') === 'expired') {
  showError('Your session ended. Please sign in again.');
}

pwToggle.addEventListener('click', () => {
  const showing = pwInput.type === 'text';
  pwInput.type = showing ? 'password' : 'text';
  pwToggle.innerHTML = '';
  pwToggle.setAttribute('data-icon', showing ? 'eye' : 'eyeOff');
  pwToggle.__hydrated = false;
  advixHydrateIcons(pwToggle.parentElement);
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errAlert.classList.remove('show');
  submitBtn.disabled = true; spinner.classList.add('show'); submitLbl.textContent = 'Signing in…';

  try {
    const r = await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-ADVIX-Admin': '1' },
      body: JSON.stringify({
        username: document.getElementById('username').value.trim(),
        password: pwInput.value,
      }),
    });
    let d = null;
    try { d = await r.json(); } catch { /* not JSON */ }
    if (!d || !d.success) {
      showError((d && d.error) || 'Sign in failed.');
      return;
    }
    window.location.href = `${BASE}/dashboard`;
  } catch {
    showError('Network error: could not reach the server.');
  } finally {
    submitBtn.disabled = false; spinner.classList.remove('show'); submitLbl.textContent = 'Sign in';
  }
});
