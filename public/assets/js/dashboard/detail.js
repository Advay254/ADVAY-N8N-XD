// Connection detail page: header and tabs. Each tab is its own module.

import { el, button, statusBadge, healthChip, pageHeader, tabs, banner, errorState, skeletonLines, mount, toast, withBusy } from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { renderOverview } from './tabOverview.js';
import { renderWebhookTab } from './tabWebhook.js';
import { renderActivityTab } from './tabActivity.js';
import { renderConversationsTab } from './tabConversations.js';
import { renderAutoStatusTab } from './tabAutoStatus.js';
import { renderDangerTab } from './tabDanger.js';
import { openAddConnection } from './addConnection.js';

const TABS = [
  { id: 'overview', label: 'Overview', render: renderOverview },
  { id: 'webhook', label: 'Webhook and keys', render: renderWebhookTab },
  { id: 'activity', label: 'Activity', render: renderActivityTab },
  { id: 'conversations', label: 'Conversations', render: renderConversationsTab },
  { id: 'autostatus', label: 'Auto status', render: renderAutoStatusTab },
  { id: 'danger', label: 'Danger zone', render: renderDangerTab },
];

export async function renderDetail(name, tabId) {
  const active = TABS.find((t) => t.id === tabId) ? tabId : 'overview';
  const root = el('div');
  const header = el('div');
  const panel = el('div', { id: 'tabpanel', role: 'tabpanel', 'aria-labelledby': `tab-${active}` });
  let destroyed = false;
  let tabScreen = null;

  const list = await api.get('/sessions');
  const row = list.connections.find((c) => c.name === name);
  if (!row) {
    return { node: el('div', { class: 'stack' }, pageHeader({ title: 'Connection not found', back: { href: '#/connections', label: 'Connections' } }),
      banner('warning', 'No connection with that name', `There is no connection named "${name}". It may have been deleted.`)), title: 'Connection' };
  }
  const ctx = { name, row, meta: list, reload: () => { window.location.reload(); } };

  // Safety data feeds the header chips and the overview.
  let safety = null;
  try { safety = await api.get(conn(name, '/safety')); } catch { safety = null; }
  ctx.safety = safety;
  const paused = !!(safety && safety.health && safety.health.pausedUntil);

  const actions = [];
  if (row.status === 'disconnected' && row.linkState === 'linked') {
    const re = button('Reconnect', { kind: 'secondary', icon: 'refresh' });
    re.addEventListener('click', () => withBusy(re, async () => {
      try { await api.post(conn(name, '/session/reconnect')); toast('Reconnecting.'); setTimeout(() => window.location.reload(), 1500); }
      catch (e) { toast(errorMessage(e), 'error'); }
    }));
    actions.push(re);
  }
  if (row.linkState !== 'linked') {
    const link = button('Link number', { kind: 'primary', icon: 'phone' });
    link.addEventListener('click', () => openAddConnection({ meta: list, resumeName: name, onChanged: () => window.location.reload() }));
    actions.push(link);
  }

  mount(header,
    pageHeader({ title: name, back: { href: '#/connections', label: 'Connections' }, actions }),
    el('div', { class: 'cluster detail-chips' }, statusBadge(row.status, paused), healthChip(safety && safety.health && safety.health.rating)));

  const bar = tabs(TABS.map(({ id, label }) => ({ id, label })), active, (id) => { window.location.hash = `#/connections/${encodeURIComponent(name)}/${id}`; });
  const def = TABS.find((t) => t.id === active);
  mount(panel, skeletonLines(5));
  root.append(header, bar, panel);

  def.render(ctx).then((screen) => {
    if (destroyed) { if (screen && screen.destroy) screen.destroy(); return; }
    tabScreen = screen;
    mount(panel, screen.node);
  }).catch((err) => { if (!destroyed) mount(panel, errorState(errorMessage(err), () => window.location.reload())); });

  return { node: root, title: name, destroy: () => { destroyed = true; if (tabScreen && tabScreen.destroy) tabScreen.destroy(); } };
}
