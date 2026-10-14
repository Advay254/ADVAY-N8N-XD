// Danger zone tab: log out and delete, each behind a typed confirmation.

import { el, button, card, banner, confirmDialog, withBusy, toast } from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';

export async function renderDangerTab(ctx) {
  const { name, row } = ctx;
  const root = el('div', { class: 'stack-lg' });

  const logout = button('Log out this number', { kind: 'danger', icon: 'log-out', disabled: row.linkState !== 'linked' });
  logout.addEventListener('click', () => withBusy(logout, async () => {
    const ok = await confirmDialog({
      title: 'Log out this number?', danger: true, confirmLabel: 'Log out', typeToConfirm: name,
      message: 'The number is unlinked from WhatsApp and the connection stops receiving and sending. The connection, its keys and its settings stay, and you can link a number again later.',
    });
    if (!ok) return;
    try { await api.post(conn(name, '/session/logout')); toast('Logged out.'); setTimeout(() => window.location.reload(), 800); }
    catch (e) { toast(errorMessage(e), 'error'); }
  }));
  root.append(card({
    title: 'Log out', sub: 'Unlink the WhatsApp number but keep the connection.',
    body: el('div', { class: 'stack' }, row.linkState !== 'linked' ? banner('info', null, 'This connection has no linked number, so there is nothing to log out.') : null, el('div', { class: 'cluster' }, logout)),
  }));

  const del = button('Delete connection', { kind: 'danger', icon: 'trash' });
  del.addEventListener('click', () => withBusy(del, async () => {
    const ok = await confirmDialog({
      title: 'Delete this connection?', danger: true, confirmLabel: 'Delete connection', typeToConfirm: name,
      message: 'This unlinks the number, removes its credentials, settings and keys, and its API key stops working. It cannot be undone.',
    });
    if (!ok) return;
    try { await api.del(conn(name)); toast('Connection deleted.'); window.location.hash = '#/connections'; }
    catch (e) { toast(errorMessage(e), 'error'); }
  }));
  root.append(card({
    title: 'Delete connection', sub: 'Remove this connection permanently.',
    body: el('div', { class: 'cluster' }, del),
  }));
  return { node: root };
}
