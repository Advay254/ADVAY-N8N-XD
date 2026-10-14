// Connections (home): the list of connections as cards, with the add flow.

import { el, button, statusBadge, healthChip, pageHeader, emptyState, skeletonCards, errorState, hostOf, mount } from '../shared/ui.js';
import { icon } from '../shared/icons.js';
import { api, conn, errorMessage } from './api.js';
import { openAddConnection } from './addConnection.js';

export function usageSentence(safety) {
  if (!safety || !safety.usage) return 'Usage not available';
  const m = safety.usage.messagesPerDay;
  return `${m.used} of ${m.limit} messages today`;
}

function connectionCard(c) {
  const phone = c.phoneNumber ? `+${c.phoneNumber}` : 'Not linked yet';
  const host = hostOf(c.webhookUrl);
  const statusSlot = el('span', null, statusBadge(c.status, false));
  const healthSlot = el('span', null, el('span', { class: 'chip chip-neutral' }, icon('shield'), 'Checking health'));
  const usageSlot = el('div', { class: 'row-sub', text: 'Loading usage' });

  const card = el('article', { class: 'card stack', 'aria-label': `Connection ${c.name}` },
    el('div', { class: 'cluster-between' },
      el('div', { class: 'min-w0' }, el('h2', { class: 'card-title', text: c.name }), el('div', { class: 'card-sub mono', text: phone })),
      statusSlot),
    el('div', { class: 'cluster' }, healthSlot),
    usageSlot,
    el('div', { class: 'row-sub' }, el('span', { class: 'muted', text: 'Webhook: ' }), host ? el('span', { class: 'mono', text: host }) : 'Not set'),
    el('a', { class: 'btn btn-secondary btn-block', href: `#/connections/${encodeURIComponent(c.name)}`, 'aria-label': `Open ${c.name}` }, 'Open', icon('chevron-right')));

  // Health and usage come from the safety route, one request per card.
  api.get(conn(c.name, '/safety')).then((s) => {
    const paused = !!(s.health && s.health.pausedUntil);
    mount(statusSlot, statusBadge(c.status, paused));
    mount(healthSlot, healthChip(s.health && s.health.rating));
    usageSlot.textContent = usageSentence(s);
  }).catch(() => {
    mount(healthSlot, healthChip(null));
    usageSlot.textContent = 'Usage not available';
  });
  return card;
}

export async function renderConnections() {
  const root = el('div', { class: 'stack-lg' });
  const listZone = el('div');
  let meta = null;

  const addBtn = button('Add connection', { kind: 'primary', icon: 'plus' });
  const countText = el('span', { class: 'sub' });
  const limitNote = el('p', { class: 'help', hidden: true });

  async function load() {
    mount(listZone, skeletonCards(3));
    try {
      const d = await api.get('/sessions');
      meta = d;
      const n = d.connections.length;
      countText.textContent = `${n} of ${d.maxConnections} connections used`;
      const full = n >= d.maxConnections;
      addBtn.disabled = full;
      addBtn.setAttribute('aria-disabled', full ? 'true' : 'false');
      limitNote.hidden = !full;
      limitNote.textContent = full ? 'The connection limit is reached. Raise it in Settings, or delete a connection you no longer need.' : '';
      if (!n) {
        mount(listZone, emptyState({
          iconName: 'link', title: 'No connections yet',
          text: 'A connection links one WhatsApp number to your webhook. Add your first one to get started.',
          action: button('Add connection', { kind: 'primary', icon: 'plus', onClick: openFlow }),
        }));
      } else {
        mount(listZone, el('div', { class: 'grid grid-cards' }, d.connections.map(connectionCard)));
      }
    } catch (err) {
      mount(listZone, errorState(errorMessage(err), load));
    }
  }

  function openFlow() {
    if (!meta) return;
    openAddConnection({ meta, onChanged: load });
  }
  addBtn.addEventListener('click', openFlow);

  root.append(
    pageHeader({ title: 'Connections', sub: ' ', actions: [addBtn] }),
    limitNote,
    listZone);
  // The count sits under the title.
  const sub = root.querySelector('.page-header .sub');
  sub.textContent = '';
  sub.append(countText);
  await load();
  return { node: root, title: 'Connections' };
}
