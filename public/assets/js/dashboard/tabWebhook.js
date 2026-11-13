// Webhook and keys tab. A connection can have up to 3 webhooks, each with its own address and its own list of events.

import {
  el, button, card, textField, switchRow, banner, keyReveal, openModal, confirmDialog, withBusy, mount, toast,
  dataTable, emptyState, errorState, skeletonLines, badge, fmtDateTime,
} from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { validateWebhook } from './addConnection.js';

const EVENT_TEXT = {
  'message.received': ['Messages received', 'A new message arrives.'],
  'message.status': ['Message status', 'Sent, delivered or read updates.'],
  'message.reaction': ['Reactions', 'Someone reacts to a message.'],
  'message.deleted': ['Messages deleted', 'A message is deleted for everyone.'],
  'message.edited': ['Messages edited', 'A message is edited.'],
  'status.received': ['Statuses received', 'A contact posts a status.'],
  'group.participants.update': ['Group members changed', 'Someone joins, leaves or is removed.'],
  'group.updated': ['Group details changed', 'A group name or setting changes.'],
  'call.received': ['Calls received', 'Someone calls the number.'],
  'contact.updated': ['Contacts updated', 'A contact changes. Sends a lot of events.'],
  'presence.update': ['Presence updates', 'Typing and online changes. Sends a lot of events.'],
  'status.auto_viewed': ['Statuses viewed automatically', 'The auto status feature viewed a status.'],
  'status.auto_liked': ['Statuses liked automatically', 'The auto status feature liked a status.'],
  'chat.paused': ['Chat paused', 'You replied from your phone, so the bot went quiet in that chat. Off by default.'],
  'chat.resumed': ['Chat resumed', 'A paused chat is active again. Off by default.'],
};

function showSecret(title, label, value) {
  const done = button('Done', { kind: 'primary' });
  const m = openModal({ title, dismissible: false, wide: true,
    body: el('div', { class: 'stack' }, banner('warning', 'Shown only once', 'Copy it now. It cannot be shown again, and the old one no longer works.'), keyReveal({ label, value })),
    footer: [done] });
  done.addEventListener('click', () => m.close());
}

export async function renderWebhookTab(ctx) {
  const { name, row, meta } = ctx;
  const root = el('div', { class: 'stack-lg' });
  const maxHooks = (meta.limits && meta.limits.maxWebhooks) || 3;

  // The list of event switches of one webhook.
  function eventSwitches(selected) {
    const list = el('div', { class: 'switch-list' });
    const toggles = new Map();
    for (const ev of meta.eventTypes) {
      const [title, help] = EVENT_TEXT[ev] || [ev, ''];
      const noisy = meta.noisyEvents.includes(ev);
      const t = switchRow({ title: noisy ? `${title} (noisy)` : title, help: help || ev, checked: selected.includes(ev) });
      toggles.set(ev, t.input);
      list.append(t.row);
    }
    return { list, chosen: () => meta.eventTypes.filter((ev) => toggles.get(ev).checked) };
  }

  // ----- Webhook 1 (the main one) -----
  const url = textField({ label: 'Webhook URL', type: 'url', inputmode: 'url', value: row.webhookUrl || '', placeholder: 'https://example.com/webhook', help: 'Events are sent here as signed POST requests. Leave empty to turn this webhook off.' });
  const main = eventSwitches(row.settings.events);

  // ----- Extra webhooks (2 and 3) -----
  const hooks = [];                                  // { id, url, ev, node, test, note }
  const hooksZone = el('div', { class: 'stack' });
  const addBtn = button('Add a webhook', { kind: 'secondary', icon: 'plus' });

  const posLabel = (id) => {
    if (!id) return 'Webhook 1';
    const i = hooks.findIndex((h) => h.id === id);
    return i >= 0 ? `Webhook ${i + 2}` : 'Removed webhook';
  };

  function addHook(data) {
    const h = { id: data.id || null };
    h.url = textField({ label: 'Webhook URL', type: 'url', inputmode: 'url', value: data.url || '', placeholder: 'https://example.com/other-webhook', help: 'Events are sent here as signed POST requests. Same signing secret as the other webhooks.' });
    h.ev = eventSwitches(data.events || []);
    h.title = el('h3', { class: 'label' });
    h.remove = button('Remove', { kind: 'ghost', small: true, icon: 'trash' });
    h.test = button('Send test event', { kind: 'secondary', small: true, icon: 'send' });
    h.note = el('div', { class: 'stack-sm', role: 'status' });
    h.remove.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Remove this webhook?', message: 'It stops receiving events once you press Save changes.', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
      hooks.splice(hooks.indexOf(h), 1);
      h.node.remove();
      refreshHooks();
    });
    h.test.addEventListener('click', () => withBusy(h.test, async () => {
      mount(h.note);
      if (!h.id) { mount(h.note, banner('info', 'Save first', 'Press Save changes, then send the test.')); return; }
      try {
        const d = await api.post(conn(name, '/webhook-test'), { webhook: h.id });
        const r = d.result;
        mount(h.note, r.ok
          ? banner('success', 'The receiver accepted the test', `Status ${r.status} in ${r.ms} ms.`)
          : banner('danger', 'The test did not go through', r.error || 'The receiver did not accept it.'));
      } catch (e) { mount(h.note, banner('danger', 'The test could not be sent', errorMessage(e))); }
    }));
    h.node = el('div', { class: 'stack' },
      el('div', { class: 'cluster' }, h.title, h.remove),
      h.url.field,
      el('div', null, el('h4', { class: 'label', text: 'Events to send' }), h.ev.list),
      el('div', { class: 'cluster' }, h.test), h.note);
    hooks.push(h);
    hooksZone.append(h.node);
    refreshHooks();
  }

  function refreshHooks() {
    hooks.forEach((h, i) => { h.title.textContent = `Webhook ${i + 2}`; });
    const full = hooks.length + 1 >= maxHooks;
    addBtn.disabled = full;
    addBtn.title = full ? `A connection can have at most ${maxHooks} webhooks.` : '';
  }
  addBtn.addEventListener('click', () => { if (hooks.length + 1 < maxHooks) addHook({ events: main.chosen() }); });
  for (const h of (row.webhooks || [])) addHook(h);

  // ----- Delivery settings (shared by all webhooks) -----
  const media = switchRow({ title: 'Download media', help: 'Save incoming photos, videos and files and include a link in the webhook. Links last 7 minutes, then the file is deleted. Applies to all webhooks of this connection.', checked: !!row.settings.downloadMedia });
  const ceiling = meta.limits.maxMediaMbCeiling;
  const maxMb = textField({ label: 'Largest media file (MB)', type: 'number', inputmode: 'numeric', value: row.settings.maxMediaMb, min: 1, max: ceiling, help: `From 1 to ${ceiling} MB. ${ceiling} MB is the most the server allows.` });
  const retryMax = meta.limits.webhookRetryMinutesMax;
  const retryMin = textField({ label: 'Keep retrying a failed delivery for (minutes)', type: 'number', inputmode: 'numeric', value: row.settings.webhookRetryMinutes, min: 0, max: retryMax,
    help: `From 0 to ${retryMax}. If a receiver does not answer, events are retried for this long and then deleted. They are never delivered later. 0 means no retries. Applies to all webhooks.` });
  const saveErr = el('div');
  const save = button('Save changes', { kind: 'primary' });
  save.addEventListener('click', () => withBusy(save, async () => {
    mount(saveErr);
    const ue = validateWebhook(url.input.value);
    const n = Number(maxMb.input.value);
    const me = Number.isInteger(n) && n >= 1 && n <= ceiling ? '' : `Enter a whole number from 1 to ${ceiling}.`;
    const r = Number(retryMin.input.value);
    const re = retryMin.input.value !== '' && Number.isInteger(r) && r >= 0 && r <= retryMax ? '' : `Enter a whole number from 0 to ${retryMax}.`;
    url.setError(ue); maxMb.setError(me); retryMin.setError(re);
    let bad = !!(ue || me || re);
    const seen = new Set(url.input.value.trim() ? [url.input.value.trim()] : []);
    for (const h of hooks) {
      const v = h.url.input.value.trim();
      let e = v ? validateWebhook(v) : 'Enter the webhook URL, or remove this webhook.';
      if (!e && seen.has(v)) e = 'Two webhooks cannot use the same address.';
      h.url.setError(e);
      if (e) bad = true; else seen.add(v);
    }
    if (bad) return;
    try {
      const d = await api.put(conn(name), {
        webhookUrl: url.input.value.trim(),
        settings: { events: main.chosen(), downloadMedia: media.input.checked, maxMediaMb: n, webhookRetryMinutes: r },
        webhooks: hooks.map((h) => ({ ...(h.id ? { id: h.id } : {}), url: h.url.input.value.trim(), events: h.ev.chosen() })),
      });
      const saved = (d.connection && d.connection.webhooks) || [];
      hooks.forEach((h, i) => { if (saved[i]) h.id = saved[i].id; });
      toast('Webhook settings saved.');
    } catch (e) { mount(saveErr, banner('danger', 'Not saved', errorMessage(e))); }
  }));

  root.append(card({
    title: 'Webhook 1', sub: 'The main webhook: where events go and which ones are sent.',
    body: el('div', { class: 'stack' }, url.field,
      el('div', null, el('h3', { class: 'label', text: 'Events to send' }), main.list)),
  }));
  root.append(card({
    title: 'More webhooks', sub: `Send events to other addresses too, each with its own events. Up to ${maxHooks} webhooks in all.`,
    body: el('div', { class: 'stack' }, hooksZone, el('div', { class: 'cluster' }, addBtn)),
  }));
  root.append(card({
    title: 'Delivery settings', sub: 'These apply to every webhook of this connection.',
    body: el('div', { class: 'stack' }, media.row, maxMb.field, retryMin.field, saveErr, el('div', { class: 'cluster' }, save)),
  }));

  // ----- Test webhook 1 -----
  const testOut = el('div', { class: 'stack-sm', role: 'status' });
  const test = button('Send test event', { kind: 'secondary', icon: 'send' });
  test.addEventListener('click', () => withBusy(test, async () => {
    mount(testOut);
    try {
      const d = await api.post(conn(name, '/webhook-test'));
      const r = d.result;
      mount(testOut, r.ok
        ? banner('success', 'The receiver accepted the test', `Status ${r.status} in ${r.ms} ms.`)
        : banner('danger', 'The test did not go through', r.error || 'The receiver did not accept it.'));
    } catch (e) { mount(testOut, banner('danger', 'The test could not be sent', errorMessage(e))); }
  }));
  root.append(card({
    title: 'Test webhook 1', sub: 'Sends one signed test event right now to the saved address of webhook 1. Save changes first if you edited the URL. The other webhooks have their own test button.',
    body: el('div', { class: 'stack' }, el('div', { class: 'cluster' }, test), testOut),
  }));

  // ----- Recent deliveries -----
  const outcomeBadge = (o) => badge(o === 'delivered' ? 'Delivered' : o === 'will retry' ? 'Will retry' : o === 'expired' ? 'Deleted, too old' : 'Dropped',
    o === 'delivered' ? 'success' : o === 'will retry' ? 'warning' : 'danger');
  const deliveriesZone = el('div');
  async function loadDeliveries() {
    mount(deliveriesZone, skeletonLines(4));
    try {
      const d = await api.get(conn(name, '/deliveries'));
      if (!d.deliveries.length) {
        mount(deliveriesZone, emptyState({ iconName: 'send', title: 'No deliveries yet', text: 'Attempts to reach your webhooks show up here.' }));
        return;
      }
      mount(deliveriesZone, dataTable([
        { key: 'at', label: 'Time', render: (e) => fmtDateTime(e.at) },
        { key: 'webhook', label: 'Webhook', render: (e) => posLabel(e.webhook) },
        { key: 'event', label: 'Event', render: (e) => e.event },
        { key: 'outcome', label: 'Result', render: (e) => outcomeBadge(e.outcome) },
        { key: 'detail', label: 'Detail', render: (e) => [e.status ? `Status ${e.status}` : (e.error ? `Error ${e.error}` : ''), e.reason || '', `Attempt ${e.attempt}`].filter(Boolean).join(', ') },
      ], d.deliveries));
    } catch (e) { mount(deliveriesZone, errorState(errorMessage(e), loadDeliveries)); }
  }
  const refresh = button('Refresh', { kind: 'secondary', icon: 'refresh' });
  refresh.addEventListener('click', () => withBusy(refresh, loadDeliveries));
  root.append(card({
    title: 'Recent deliveries', sub: 'The last 50 attempts, kept in memory for at most 25 hours. Message content is never stored here.',
    body: el('div', { class: 'stack' }, deliveriesZone, el('div', { class: 'cluster' }, refresh)),
  }));
  loadDeliveries();

  // ----- Keys -----
  async function rotate(kind) {
    const isKey = kind === 'key';
    const ok = await confirmDialog({
      title: isKey ? 'Rotate the API key?' : 'Rotate the signing secret?',
      message: isKey
        ? 'A new API key is created and the current one stops working immediately. Update everything that uses it.'
        : 'A new signing secret is created. Deliveries to all webhooks are signed with it immediately, so update your receivers now.',
      confirmLabel: 'Rotate', danger: true,
    });
    if (!ok) return;
    try {
      const d = await api.post(conn(name, isKey ? '/rotate-key' : '/rotate-secret'));
      showSecret(isKey ? 'New API key' : 'New signing secret', isKey ? 'API key' : 'Webhook signing secret', isKey ? d.apiKey : d.webhookSecret);
    } catch (e) { toast(errorMessage(e), 'error'); }
  }
  const rotKey = button('Rotate API key', { kind: 'secondary', icon: 'key' });
  const rotSecret = button('Rotate signing secret', { kind: 'secondary', icon: 'lock' });
  rotKey.addEventListener('click', () => withBusy(rotKey, () => rotate('key')));
  rotSecret.addEventListener('click', () => withBusy(rotSecret, () => rotate('secret')));
  root.append(card({
    title: 'Keys', sub: 'The API key and the signing secret are never shown again after they are created. Rotate one if it is lost or exposed. All webhooks of a connection share one signing secret.',
    body: el('div', { class: 'cluster' }, rotKey, rotSecret),
  }));
  return { node: root };
}
