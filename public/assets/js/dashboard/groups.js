// Groups: the groups this connection is in, and creating a new one.

import {
  el, mount, button, card, pageHeader, emptyState, errorState, skeletonLines, toast, withBusy, openModal,
  textField, textareaField, badge, banner, avatarInitials, fmtRelative, runSafe, safetyResult,
} from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { openWorkspace, withConnection, loadSafety, usageFrom, historyNote, parseNumbers } from './workspace.js';

export const roleBadge = (role) => (role === 'superadmin' ? badge('Owner', 'success') : role === 'admin' ? badge('Admin', 'success') : badge('Member', 'neutral'));

export async function renderGroups() {
  const ws = await openWorkspace('groups');
  if (ws.blocker) return { node: el('div', null, pageHeader({ title: 'Groups', sub: 'Groups of a connection.' }), card({ body: ws.blocker })), title: 'Groups' };
  const name = ws.name;
  let destroyed = false;
  const zone = el('div');
  const usageZone = el('div', { class: 'stack-sm' });

  async function refreshUsage(target) {
    const s = await loadSafety(name);
    if (!destroyed) mount(target || usageZone, usageFrom(s, 'lookupsPerDay', 'Lookups today'), usageFrom(s, 'groupsCreatedPerDay', 'Groups created today'));
  }

  async function load(refresh, btn) {
    const run = async () => {
      if (!btn) mount(zone, skeletonLines(5));
      const o = await runSafe(() => api.get(`${conn(name, '/groups')}${refresh ? '?refresh=1' : ''}`));
      if (destroyed) return;
      if (o.kind === 'refused') { mount(zone, safetyResult(o)); return; }
      if (o.kind === 'error') { mount(zone, errorState(o.message, () => load(false))); return; }
      if (o.kind === 'queued') { mount(zone, safetyResult(o)); return; }
      const d = o.data;
      const sub = d.cached ? `Shown from a saved list from ${fmtRelative(d.cachedAt)}. Refreshing counts as one lookup.` : 'Freshly loaded from WhatsApp.';
      if (!d.groups.length) {
        mount(zone, emptyState({ iconName: 'users', title: 'No groups yet', text: 'This connection is not in any group. Create one, or get added to one.' }));
        return;
      }
      const sorted = d.groups.slice().sort((a, b) => a.subject.localeCompare(b.subject));
      mount(zone, el('p', { class: 'fine-print', text: sub }), el('div', { class: 'rows' }, sorted.map((g) => el('a', { class: 'row row-link', href: withConnection(`/groups/${encodeURIComponent(g.id)}`, name) },
        avatarInitials(g.subject || 'Group'),
        el('div', { class: 'row-main' }, el('div', { class: 'row-title', text: g.subject || 'Unnamed group' }), el('div', { class: 'row-sub', text: g.size ? `${g.size} members` : 'Members unknown' })),
        el('div', { class: 'row-end' }, roleBadge(g.role))))));
      refreshUsage();
    };
    if (btn) await withBusy(btn, run); else await run();
  }

  function openCreate() {
    const nameF = textField({ label: 'Group name', maxlength: 100 });
    const people = textareaField({ label: 'Numbers to add', rows: 5, placeholder: '254700000001\n254700000002', help: 'One number per line, with the country code, digits only.' });
    const out = el('div');
    const modalUsage = el('div', { class: 'stack-sm' });
    const go = button('Create group', { kind: 'primary', icon: 'plus' });
    const cancel = button('Cancel', { kind: 'secondary' });
    const warn = banner('warning', 'Creating groups is risky for a number', 'Creating groups and adding people quickly is a common reason numbers get restricted. Only add people who expect it, keep to a small number of groups per day, and do not create groups for strangers. The limits shown below cannot be raised.');
    const body = el('div', { class: 'stack' }, warn, nameF.field, people.field, modalUsage, out);
    const m = openModal({ title: 'Create a group', body, footer: [cancel, go] });
    cancel.addEventListener('click', () => m.close());
    go.addEventListener('click', async () => {
      const subject = nameF.input.value.trim();
      const { list, bad } = parseNumbers(people.input.value);
      if (!subject) { nameF.setError('Enter a group name.'); return; }
      if (bad.length) { people.setError(`These are not valid numbers: ${bad.slice(0, 3).join(', ')}`); return; }
      if (!list.length) { people.setError('Add at least one number.'); return; }
      await withBusy(go, async () => {
        const o = await runSafe(() => api.post(conn(name, '/groups'), { subject, participants: list }));
        mount(out, safetyResult(o));
        refreshUsage(modalUsage); refreshUsage();
        if (o.kind === 'sent') { toast('Group created.'); load(false); }
      });
    });
    refreshUsage(modalUsage);
  }

  const refreshBtn = button('Refresh list', { kind: 'secondary', icon: 'refresh' });
  refreshBtn.addEventListener('click', () => load(true, refreshBtn));
  const createBtn = button('Create group', { kind: 'primary', icon: 'plus', onClick: openCreate });
  const head = pageHeader({ title: 'Groups', sub: `Groups that ${name} belongs to.`, actions: [refreshBtn, createBtn] });
  load(false);
  refreshUsage();
  return { node: el('div', null, head, el('div', { class: 'stack' }, historyNote(), card({ body: zone }), card({ title: 'Your limits', sub: 'Counted by the safety engine.', body: el('div', { class: 'stack-sm' }, usageZone) }))), title: 'Groups', destroy: () => { destroyed = true; } };
}
