// Activity tab: recent events for this connection, newest first.

import { el, button, card, emptyState, errorState, skeletonLines, mount, fmtDateTime, fmtRelative } from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';

function detailText(item) {
  const parts = [];
  for (const [k, v] of Object.entries(item)) {
    if (k === 'at' || k === 'type') continue;
    if (v === null || v === undefined || typeof v === 'object') continue;
    parts.push(`${k}: ${String(v).slice(0, 80)}`);
    if (parts.length >= 4) break;
  }
  return parts.join(', ');
}

export async function renderActivityTab(ctx) {
  const zone = el('div');
  async function load() {
    mount(zone, skeletonLines(6));
    try {
      const d = await api.get(`${conn(ctx.name, '/activity')}?limit=100`);
      if (!d.activity.length) {
        mount(zone, emptyState({ iconName: 'activity', title: 'No activity yet', text: 'Events such as messages received and sending actions appear here as they happen. Activity is kept for a short time only.' }));
        return;
      }
      mount(zone, el('div', { class: 'rows' }, d.activity.map((a) => el('div', { class: 'row' },
        el('div', { class: 'row-main' }, el('div', { class: 'row-title mono', text: a.type }), el('div', { class: 'row-sub', text: detailText(a) || 'No details' })),
        el('div', { class: 'row-end', title: fmtDateTime(a.at), text: fmtRelative(a.at) })))));
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }
  const refresh = button('Refresh', { kind: 'secondary', small: true, icon: 'refresh', onClick: load });
  const c = card({ title: 'Recent activity', sub: 'Newest first. Kept for up to 25 hours.', actions: refresh, flush: false, body: zone });
  await load();
  return { node: c };
}
