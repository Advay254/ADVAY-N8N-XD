// Webhook and keys tab.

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

  // ----- Webhook and events -----
  const url = textField({ label: 'Webhook URL', type: 'url', inputmode: 'url', value: row.webhookUrl || '', placeholder: 'https://example.com/webhook', help: 'Events are sent here as signed POST requests. Leave empty to turn the webhook off.' });
  const eventsList = el('div', { class: 'switch-list' });
  const toggles = new Map();
  for (const ev of meta.eventTypes) {
    const [title, help] = EVENT_TEXT[ev] || [ev, ''];
    const noisy = meta.noisyEvents.includes(ev);
    const t = switchRow({ title: noisy ? `${title} (noisy)` : title, help: help || ev, checked: row.settings.events.includes(ev) });
    toggles.set(ev, t.input);
    eventsList.append(t.row);
  }
  const media = switchRow({ title: 'Download media', help: 'Save incoming photos, videos and files and include a link in the webhook. Links last 7 minutes, then the file is deleted.', checked: !!row.settings.downloadMedia });
  const ceiling = meta.limits.maxMediaMbCeiling;
  const maxMb = textField({ label: 'Largest media file (MB)', type: 'number', inputmode: 'numeric', value: row.settings.maxMediaMb, min: 1, max: ceiling, help: `From 1 to ${ceiling} MB. ${ceiling} MB is the most the server allows.` });
  const retryMax = meta.limits.webhookRetryMinutesMax;
  const retryMin = textField({ label: 'Keep retrying a failed delivery for (minutes)', type: 'number', inputmode: 'numeric', value: row.settings.webhookRetryMinutes, min: 0, max: retryMax,
    help: `From 0 to ${retryMax}. If your receiver does not answer, events are retried for this long and then deleted. They are never delivered later. 0 means no retries.` });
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
    if (ue || me || re) return;
    try {
      await api.put(conn(name), {
        webhookUrl: url.input.value.trim(),
        settings: { events: meta.eventTypes.filter((ev) => toggles.get(ev).checked), downloadMedia: media.input.checked, maxMediaMb: n, webhookRetryMinutes: r },
      });
      toast('Webhook settings saved.');
    } catch (e) { mount(saveErr, banner('danger', 'Not saved', errorMessage(e))); }
  }));

  root.append(card({
    title: 'Webhook', sub: 'Where events go and which ones are sent.',
    body: el('div', { class: 'stack' }, url.field,
      el('div', null, el('h3', { class: 'label', text: 'Events to send' }), eventsList),
      el('div', null, media.row),
      maxMb.field, retryMin.field, saveErr, el('div', { class: 'cluster' }, save)),
  }));

  // ----- Test webhook -----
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
    title: 'Test webhook', sub: 'Sends one signed test event right now to the saved address. Save changes first if you edited the URL.',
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
        mount(deliveriesZone, emptyState({ iconName: 'send', title: 'No deliveries yet', text: 'Attempts to reach your webhook show up here.' }));
        return;
      }
      mount(deliveriesZone, dataTable([
        { key: 'at', label: 'Time', render: (e) => fmtDateTime(e.at) },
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
        : 'A new signing secret is created. Deliveries are signed with it immediately, so update your receiver now.',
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
    title: 'Keys', sub: 'The API key and the signing secret are never shown again after they are created. Rotate one if it is lost or exposed.',
    body: el('div', { class: 'cluster' }, rotKey, rotSecret),
  }));
  return { node: root };
}
