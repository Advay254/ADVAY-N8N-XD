// Contacts: a searchable list, a details sheet, a number checker and the blocked list.

import {
  el, mount, button, card, pageHeader, emptyState, errorState, skeletonLines, toast, withBusy, confirmDialog,
  openModal, textField, searchBox, tabs, pager, avatarInitials, kvList, runSafe, safetyResult, badge, banner,
} from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { openWorkspace, withConnection, loadSafety, usageFrom } from './workspace.js';

const PAGE = 25;
const numberOf = (jid) => String(jid || '').split('@')[0].split(':')[0];
const isLid = (jid) => String(jid || '').endsWith('@lid');
const shownNumber = (jid) => (isLid(jid) ? 'Number hidden by WhatsApp' : numberOf(jid));
const nameOf = (c) => c.name || c.notify || shownNumber(c.jid);

export async function renderContacts() {
  const ws = await openWorkspace('contacts');
  const head = pageHeader({ title: 'Contacts', sub: ws.name ? `People known to ${ws.name}.` : 'People known to a connection.' });
  if (ws.blocker) return { node: el('div', null, head, card({ body: ws.blocker })), title: 'Contacts' };
  const name = ws.name;
  let active = 'contacts';
  let destroyed = false;

  const panel = el('div', { id: 'tabpanel', role: 'tabpanel' });
  const usageZone = el('div', { class: 'stack-sm' });
  const zones = new Set([usageZone]);   // every place a usage bar is shown right now

  async function refreshUsage() {
    const s = await loadSafety(name);
    if (destroyed) return;
    for (const z of zones) mount(z, usageFrom(s, 'lookupsPerDay', 'Lookups today'), usageFrom(s, 'numberChecksPerHour', 'Number checks this hour'));
  }

  // One lookup that goes through the safety engine, with its result shown in plain words.
  async function lookup(btn, zone, path, onDone) {
    await withBusy(btn, async () => {
      const o = await runSafe(() => api.get(conn(name, path)));
      if (o.kind === 'sent' || o.kind === 'queued') {
        if (o.kind === 'sent') { mount(zone); onDone(o.data); } else mount(zone, safetyResult(o));
      } else mount(zone, safetyResult(o));
      refreshUsage();
    });
  }

  // ----- details sheet -----
  function openDetails(c) {
    const picZone = el('div', { class: 'stack-sm' });
    const aboutZone = el('div', { class: 'stack-sm' });
    const existsZone = el('div', { class: 'stack-sm' });
    const resultZone = el('div');
    const sheetUsage = el('div', { class: 'stack-sm' });
    zones.add(sheetUsage);
    const rows = [['Name', c.name || 'Not saved'], ['Push name', c.notify || 'Not available'], ['Number', shownNumber(c.jid)]];
    const picBtn = button('Load profile picture', { kind: 'secondary', icon: 'user', block: true });
    const aboutBtn = button('Load About', { kind: 'secondary', icon: 'info', block: true });
    const existsBtn = button('Check on WhatsApp', { kind: 'secondary', icon: 'circle-check', block: true });
    picBtn.addEventListener('click', () => lookup(picBtn, resultZone, `/contacts/${encodeURIComponent(c.jid)}/profilepic`, (d) => {
      mount(picZone, d.profilePicUrl
        ? el('a', { class: 'btn btn-secondary', href: d.profilePicUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open profile picture')
        : el('p', { class: 'fine-print', text: 'No profile picture is set, or it is hidden from this number.' }));
    }));
    aboutBtn.addEventListener('click', () => lookup(aboutBtn, resultZone, `/contacts/${encodeURIComponent(c.jid)}/status`, (d) => {
      mount(aboutZone, el('p', { text: d.status ? `About: ${d.status}` : 'No About text is set, or it is hidden from this number.' }));
    }));
    existsBtn.addEventListener('click', () => lookup(existsBtn, resultZone, `/contacts/${encodeURIComponent(c.jid)}/exists`, (d) => {
      mount(existsZone, d.registered ? badge('On WhatsApp', 'success') : badge('Not on WhatsApp', 'danger'));
    }));
    const msg = el('a', { class: 'btn btn-primary btn-block', href: withConnection(`/chats/${encodeURIComponent(c.jid)}`, name) }, 'Message');
    const block = button('Block', { kind: 'secondary', icon: 'ban', block: true });
    const unblock = button('Unblock', { kind: 'secondary', icon: 'ban', block: true });
    async function setBlock(btn, value) {
      const ok = await confirmDialog({
        title: value ? 'Block this contact?' : 'Unblock this contact?',
        message: value ? `${nameOf(c)} will not be able to message or call this number.` : `${nameOf(c)} will be able to message this number again.`,
        confirmLabel: value ? 'Block' : 'Unblock', danger: value,
      });
      if (!ok) return;
      await withBusy(btn, async () => {
        try { await api.post(conn(name, `/contacts/${encodeURIComponent(c.jid)}/block`), { block: value }); toast(value ? 'Contact blocked.' : 'Contact unblocked.'); }
        catch (e) { toast(errorMessage(e), 'error'); }
      });
    }
    block.addEventListener('click', () => setBlock(block, true));
    unblock.addEventListener('click', () => setBlock(unblock, false));
    const close = button('Close', { kind: 'secondary' });
    const body = el('div', { class: 'stack' },
      el('div', { class: 'stack-sm center-stack' }, avatarInitials(nameOf(c), true), el('div', { class: 'row-title', text: nameOf(c) })),
      kvList(rows), picZone, aboutZone, existsZone, resultZone,
      el('div', { class: 'stack-sm' }, picBtn, aboutBtn, existsBtn),
      sheetUsage,
      el('div', { class: 'stack-sm' }, msg, block, unblock));
    const m = openModal({ title: 'Contact', body, footer: [close], onClose: () => zones.delete(sheetUsage) });
    close.addEventListener('click', () => m.close());
    refreshUsage();
  }

  // ----- contacts tab -----
  function contactsTab() {
    const st = { offset: 0, search: '' };
    const zone = el('div');
    const searchBx = searchBox({ label: 'Search contacts', placeholder: 'Search by name or number', onInput: (v) => { st.search = v; st.offset = 0; load(); } });
    async function load() {
      mount(zone, skeletonLines(6));
      try {
        const qs = new URLSearchParams({ limit: String(PAGE), offset: String(st.offset) });
        if (st.search) qs.set('search', st.search);
        const d = await api.get(`${conn(name, '/contacts')}?${qs}`);
        if (destroyed) return;
        if (!d.total) {
          mount(zone, emptyState({ iconName: 'contact', title: st.search ? 'No contacts match' : 'No contacts yet', text: st.search ? 'Try a different name or number.' : 'Contacts sync a minute or so after a number connects.' }));
          return;
        }
        mount(zone, el('div', { class: 'rows' }, d.contacts.map((c) => {
          const b = el('button', { type: 'button', class: 'row row-link' }, avatarInitials(nameOf(c)),
            el('div', { class: 'row-main' }, el('div', { class: 'row-title', text: nameOf(c) }),
              el('div', { class: 'row-sub', text: [c.notify && c.name ? c.notify : '', shownNumber(c.jid)].filter(Boolean).join(' - ') })));
          b.addEventListener('click', () => openDetails(c));
          return b;
        })), pager({ total: d.total, offset: st.offset, limit: PAGE, onPage: (o) => { st.offset = o; load(); } }));
      } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
    }
    load();
    return el('div', { class: 'stack' }, searchBx.node, zone);
  }

  // ----- check a number -----
  function checkTab() {
    const f = textField({ label: 'Phone number with country code', placeholder: '254700000000', inputmode: 'numeric', help: 'Digits only, for example 254700000000. No plus sign, spaces or dashes.' });
    const go = button('Check on WhatsApp', { kind: 'primary', icon: 'circle-check' });
    const out = el('div', { class: 'stack-sm' });
    go.addEventListener('click', async () => {
      const v = f.input.value.trim();
      if (!/^\d{7,15}$/.test(v)) { f.setError('Enter 7 to 15 digits, starting with the country code. Digits only.'); return; }
      await withBusy(go, async () => {
        const o = await runSafe(() => api.get(conn(name, `/contacts/${v}/exists`)));
        if (o.kind !== 'sent') { mount(out, safetyResult(o)); refreshUsage(); return; }
        const d = o.data;
        mount(out, d.registered
          ? banner('success', 'This number is on WhatsApp', 'You can message it from Chats. Reply to people who expect to hear from you; cold messages are the most common reason for restrictions.')
          : banner('warning', 'This number is not on WhatsApp', 'Messages to it would fail, so none were sent.'),
          d.registered ? el('a', { class: 'btn btn-primary', href: withConnection(`/chats/${encodeURIComponent(d.whatsappJid || `${v}@s.whatsapp.net`)}`, name) }, 'Message this number') : null);
        refreshUsage();
      });
    });
    return el('div', { class: 'stack' }, f.field, go, out, usageZone,
      el('p', { class: 'fine-print', text: 'Checks are counted. Checking many numbers quickly is a common reason for restrictions, so this connection has a limit per hour.' }));
  }

  // ----- blocked -----
  function blockedTab() {
    const zone = el('div');
    async function load() {
      mount(zone, skeletonLines(4));
      try {
        const d = await api.get(conn(name, '/contacts/blocklist'));
        if (destroyed) return;
        if (!d.blocklist.length) { mount(zone, emptyState({ iconName: 'ban', title: 'No blocked contacts', text: 'People you block appear here.' })); return; }
        mount(zone, el('div', { class: 'rows' }, d.blocklist.map((jid) => {
          const un = button('Unblock', { kind: 'secondary', small: true });
          un.addEventListener('click', async () => {
            const ok = await confirmDialog({ title: 'Unblock this contact?', message: `${shownNumber(jid)} will be able to message this number again.`, confirmLabel: 'Unblock' });
            if (!ok) return;
            await withBusy(un, async () => {
              try { await api.post(conn(name, `/contacts/${encodeURIComponent(jid)}/block`), { block: false }); toast('Contact unblocked.'); load(); }
              catch (e) { toast(errorMessage(e), 'error'); }
            });
          });
          return el('div', { class: 'row' }, avatarInitials(shownNumber(jid)), el('div', { class: 'row-main' }, el('div', { class: 'row-title', text: shownNumber(jid) })), el('div', { class: 'row-end' }, un));
        })));
        refreshUsage();
      } catch (e) {
        mount(zone, e && e.data && e.data.rule ? safetyResult({ kind: 'refused', message: e.message, retrySeconds: e.data.retryAfterSeconds || 0 }) : errorState(errorMessage(e), load));
      }
    }
    load();
    return el('div', { class: 'stack' }, el('p', { class: 'fine-print', text: 'Loading this list counts as one lookup.' }), zone, usageZone);
  }

  const TABS = [
    { id: 'contacts', label: 'Contacts', render: contactsTab },
    { id: 'check', label: 'Check a number', render: checkTab },
    { id: 'blocked', label: 'Blocked', render: blockedTab },
  ];
  function show(id) {
    active = id;
    mount(bar, tabs(TABS.map(({ id: i, label }) => ({ id: i, label })), id, show));
    panel.setAttribute('aria-labelledby', `tab-${id}`);
    mount(panel, TABS.find((t) => t.id === id).render());
    refreshUsage();
  }
  const bar = el('div');
  show(active);

  return { node: el('div', null, head, bar, panel), title: 'Contacts', destroy: () => { destroyed = true; } };
}
