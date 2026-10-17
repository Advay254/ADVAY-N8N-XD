// Conversations tab: settings that shape how conversations reach your workflow.
// Each feature is one card built by a function in CARDS, so a later feature adds
// a card by adding one function to that list. Every limit shown is the one the
// server enforces; the server stays the authority.

import { el, button, card, switchRow, textField, banner, skeletonLines, errorState, withBusy, mount, toast } from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';

// ----- Card: Message batching -----
async function batchingCard(ctx) {
  const url = conn(ctx.name, '/batching/settings');
  const zone = el('div');
  mount(zone, skeletonLines(4));
  const c = card({
    title: 'Message batching',
    sub: 'Off by default. Applies to this connection only.',
    body: zone,
  });

  async function load() {
    mount(zone, skeletonLines(4));
    try {
      const d = await api.get(url);
      build(d.settings, d.ceilings);
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }

  function build(s, lim) {
    const on = switchRow({
      title: 'Batch messages',
      help: 'When someone sends several short text messages in a row in a private chat, wait until they have finished and tell your workflow once, with everything combined.',
      checked: s.enabled,
    });
    const quiet = textField({
      label: `Quiet time (seconds, ${lim.quietSecondsMin} to ${lim.quietSecondsMax})`,
      type: 'number', inputmode: 'numeric', min: lim.quietSecondsMin, max: lim.quietSecondsMax, value: s.quietSeconds,
      help: 'How long to wait after the latest message before delivering.',
    });
    const hold = textField({
      label: `Maximum hold (seconds, ${lim.maxHoldSecondsMin} to ${lim.maxHoldSecondsMax})`,
      type: 'number', inputmode: 'numeric', min: lim.maxHoldSecondsMin, max: lim.maxHoldSecondsMax, value: s.maxHoldSeconds,
      help: 'The longest a batch may wait from its first message, however many messages keep arriving. Never lower than the quiet time.',
    });
    const msg = el('div', { role: 'status', class: 'save-msg' });
    const save = button('Save message batching', { kind: 'primary' });

    save.addEventListener('click', () => withBusy(save, async () => {
      mount(msg);
      const body = { enabled: on.input.checked, quietSeconds: Number(quiet.input.value), maxHoldSeconds: Number(hold.input.value) };
      let bad = false;
      const check = (f, v, lo, hi, what) => {
        const ok = f.input.value !== '' && Number.isInteger(v) && v >= lo && v <= hi;
        f.setError(ok ? '' : `Enter a whole number from ${lo} to ${hi} for ${what}.`);
        if (!ok) bad = true;
        return ok;
      };
      const okQuiet = check(quiet, body.quietSeconds, lim.quietSecondsMin, lim.quietSecondsMax, 'the quiet time');
      const okHold = check(hold, body.maxHoldSeconds, lim.maxHoldSecondsMin, lim.maxHoldSecondsMax, 'the maximum hold');
      if (okQuiet && okHold && body.maxHoldSeconds < body.quietSeconds) {
        hold.setError('The maximum hold cannot be lower than the quiet time.');
        bad = true;
      }
      if (bad) return;
      try {
        const d = await api.put(url, body);
        build(d.settings, d.ceilings);
        const again = zone.querySelector('.save-msg');
        if (again) mount(again, banner('success', 'Saved', `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`));
        toast(d.settings.enabled ? 'Message batching is on.' : 'Message batching is off.');
      } catch (e) {
        mount(msg, banner('danger', 'Not saved', errorMessage(e)));
        toast(errorMessage(e), 'error');
      }
    }));

    mount(zone, el('div', { class: 'stack' },
      el('div', { class: 'switch-list' }, on.row),
      el('div', { class: 'field-row' }, quiet.field, hold.field),
      msg,
      el('div', { class: 'cluster' }, save)));
  }

  await load();
  return c;
}

// Add a new card to this tab by adding its builder here.
const CARDS = [batchingCard];

export async function renderConversationsTab(ctx) {
  const root = el('div', { class: 'stack-lg' });
  const nodes = await Promise.all(CARDS.map((build) => build(ctx)));
  root.append(...nodes);
  return { node: root };
}
