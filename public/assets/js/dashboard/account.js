// Account: who is signed in and when the session ends.

import { el, button, card, pageHeader, kvList, banner, withBusy, fmtDateTime, fmtUntil } from '../shared/ui.js';
import { BASE, goToLogin } from './api.js';

export async function renderAccount() {
  const me = await fetch(`${BASE}/auth/status`, { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json());
  if (!me.authenticated) { goToLogin(true); return { node: el('div') }; }

  const out = button('Sign out', { kind: 'secondary', icon: 'log-out' });
  out.addEventListener('click', () => withBusy(out, async () => {
    try { await fetch(`${BASE}/auth/logout`, { method: 'POST', credentials: 'same-origin', headers: { 'X-ADVIX-Admin': '1' } }); } catch { /* leave anyway */ }
    goToLogin(false);
  }));

  return {
    title: 'Account',
    node: el('div', { class: 'stack-lg' },
      pageHeader({ title: 'Account' }),
      card({ title: 'Signed in', body: el('div', { class: 'stack' },
        kvList([
          ['Admin name', me.username || 'Admin'],
          ['Session started', fmtDateTime(me.issuedAt)],
          ['Session ends', `${fmtDateTime(me.expiresAt)} (in ${fmtUntil(me.expiresAt)})`],
        ]),
        el('p', { class: 'help', text: `A session lasts exactly ${me.sessionHours} hours. Activity does not extend it, and you are asked to sign in again after that.` }),
        el('div', { class: 'cluster' }, out)) }),
      card({ title: 'Username and password', body: banner('info', null, 'The admin username and password are changed in the Render environment (ADMIN_USERNAME and ADMIN_PASSWORD), not here. After a change, everyone is signed out.') })),
  };
}
