// Conversations tab: settings that shape how conversations reach your workflow.
// Each feature is one card built by a function in CARDS, so a later feature adds
// a card by adding one function to that list. Every limit shown is the one the
// server enforces; the server stays the authority.

import { el, button, card, switchRow, textField, textareaField, banner, skeletonLines, errorState, emptyState, dataTable, withBusy, mount, toast, fmtDateTime, fmtUntil, confirmDialog, kvList } from '../shared/ui.js';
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

// ----- Card: Human takeover -----
// Settings card, and a list of the chats that are paused right now. Saving or
// resuming refreshes the list, so the two stay in step.
async function takeoverCard(ctx) {
  const url = conn(ctx.name, '/takeover/settings');
  const zone = el('div');
  mount(zone, skeletonLines(4));
  const c = card({
    title: 'Human takeover',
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
      title: 'Pause the bot when I reply',
      help: 'When you answer a private chat yourself from your phone, the bot and your workflow stay silent in that chat until the pause ends or you resume it.',
      checked: s.enabled,
    });
    const mins = textField({
      label: `Pause length (minutes, ${lim.pauseMinutesMin} to ${lim.pauseMinutesMax})`,
      type: 'number', inputmode: 'numeric', min: lim.pauseMinutesMin, max: lim.pauseMinutesMax, value: s.pauseMinutes,
      help: 'Each new reply from you restarts the pause from that moment.',
    });
    const list = textareaField({
      label: `Human-only numbers (one per line, up to ${lim.humanOnlyMax})`,
      value: (s.humanOnly || []).join('\n'), rows: 5,
      placeholder: '254700000000',
      help: 'Digits with the country code. The bot never answers these chats and your workflow receives nothing from them, even when the switch above is off.',
    });
    const msg = el('div', { role: 'status', class: 'save-msg' });
    const save = button('Save human takeover', { kind: 'primary' });

    save.addEventListener('click', () => withBusy(save, async () => {
      mount(msg);
      mins.setError(''); list.setError('');
      const minutes = Number(mins.input.value);
      let bad = false;
      if (mins.input.value === '' || !Number.isInteger(minutes) || minutes < lim.pauseMinutesMin || minutes > lim.pauseMinutesMax) {
        mins.setError(`Enter a whole number from ${lim.pauseMinutesMin} to ${lim.pauseMinutesMax} for the pause length.`);
        bad = true;
      }
      const lines = list.input.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const badLine = lines.find((x) => !/^\d{7,15}$/.test(x.replace(/[\s\-().+]/g, '')));
      if (badLine) { list.setError(`"${badLine}" is not a valid number. Use 7 to 15 digits with the country code.`); bad = true; }
      else if (lines.length > lim.humanOnlyMax) { list.setError(`At most ${lim.humanOnlyMax} numbers are allowed.`); bad = true; }
      if (bad) return;
      try {
        const d = await api.put(url, { enabled: on.input.checked, pauseMinutes: minutes, humanOnly: lines });
        build(d.settings, d.ceilings);
        const again = zone.querySelector('.save-msg');
        if (again) mount(again, banner('success', 'Saved', `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`));
        toast(d.settings.enabled ? 'Human takeover is on.' : 'Human takeover is off.');
        if (ctx.refreshPaused) ctx.refreshPaused();
      } catch (e) {
        mount(msg, banner('danger', 'Not saved', errorMessage(e)));
        toast(errorMessage(e), 'error');
      }
    }));

    mount(zone, el('div', { class: 'stack' },
      el('div', { class: 'switch-list' }, on.row),
      mins.field, list.field, msg,
      el('div', { class: 'cluster' }, save)));
  }

  await load();
  return c;
}

// ----- Card: Paused chats -----
async function pausedCard(ctx) {
  const zone = el('div');
  mount(zone, skeletonLines(3));
  const refresh = button('Refresh', { kind: 'secondary' });
  const c = card({
    title: 'Paused chats',
    sub: 'Chats where the bot is silent right now.',
    actions: refresh,
    body: zone,
  });

  async function load() {
    try {
      const d = await api.get(conn(ctx.name, '/takeover/paused'));
      if (!d.chats.length) {
        mount(zone, emptyState({ iconName: 'inbox', title: 'No paused chats', text: 'Chats appear here when you reply to someone from your phone.' }));
        return;
      }
      const resumeBtn = (r) => {
        const b = button('Resume', { kind: 'secondary' });
        b.addEventListener('click', () => withBusy(b, async () => {
          try {
            await api.post(conn(ctx.name, '/takeover/resume'), { chatId: r.chatId });
            toast('Chat resumed.');
            await load();
          } catch (e) { toast(errorMessage(e), 'error'); }
        }));
        return b;
      };
      mount(zone, dataTable([
        { label: 'Number', render: (r) => r.phone || r.chatId },
        { label: 'Paused until', render: (r) => `${fmtDateTime(r.endsAt)} (in ${fmtUntil(r.endsAt)})` },
        { label: 'Action', render: resumeBtn },
      ], d.chats));
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }

  refresh.addEventListener('click', () => withBusy(refresh, load));
  ctx.refreshPaused = load;
  await load();
  return c;
}

// ----- Card: Chat history -----
async function historyCard(ctx) {
  const url = conn(ctx.name, '/history/settings');
  const zone = el('div');
  mount(zone, skeletonLines(4));
  const c = card({
    title: 'Chat history',
    sub: 'Off by default. Applies to this connection only.',
    body: zone,
  });

  async function load() {
    mount(zone, skeletonLines(4));
    try {
      const d = await api.get(url);
      build(d.settings, d.stored);
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }

  function build(s, stored) {
    const on = switchRow({
      title: 'Keep recent chat history',
      help: 'The last 12 messages of each personal chat are kept for 25 hours, encrypted, and used only when your workflow asks for them. Groups, statuses and numbers on the human-only list are never kept.',
      checked: s.enabled,
    });
    const msg = el('div', { role: 'status', class: 'save-msg' });
    const save = button('Save chat history', { kind: 'primary' });
    const clear = button('Clear all history', { kind: 'danger' });
    const counts = kvList([
      ['Chats stored now', String(stored ? stored.chats : 0)],
      ['Messages stored now', String(stored ? stored.messages : 0)],
    ]);

    save.addEventListener('click', () => withBusy(save, async () => {
      mount(msg);
      try {
        const d = await api.put(url, { enabled: on.input.checked });
        build(d.settings, d.stored);
        const again = zone.querySelector('.save-msg');
        if (again) mount(again, banner('success', 'Saved', `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`));
        toast(d.settings.enabled ? 'Chat history is on.' : 'Chat history is off and the stored history was deleted.');
      } catch (e) {
        mount(msg, banner('danger', 'Not saved', errorMessage(e)));
        toast(errorMessage(e), 'error');
      }
    }));

    clear.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Clear all chat history?',
        message: 'Every stored message of this connection is deleted now. New messages are stored again if chat history is on.',
        confirmLabel: 'Clear all history', danger: true,
      });
      if (!ok) return;
      await withBusy(clear, async () => {
        try {
          await api.del(conn(ctx.name, '/history'));
          toast('Chat history cleared.');
          await load();
        } catch (e) { toast(errorMessage(e), 'error'); }
      });
    });

    mount(zone, el('div', { class: 'stack' },
      el('div', { class: 'switch-list' }, on.row),
      counts, msg,
      el('div', { class: 'cluster' }, save, clear)));
  }

  await load();
  return c;
}

// ----- Card: Self-chat commands -----
// Control the gateway by writing a command in your own "Message yourself" chat.
// The command list shown here comes from the same registry the help reply uses.
async function selfcmdCard(ctx) {
  const url = conn(ctx.name, '/selfcmd/settings');
  const zone = el('div');
  mount(zone, skeletonLines(4));
  const c = card({
    title: 'Self-chat commands',
    sub: 'Off by default. Applies to this connection only.',
    body: zone,
  });

  async function load() {
    mount(zone, skeletonLines(4));
    try {
      const d = await api.get(url);
      build(d);
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }

  function build(d) {
    const s = d.settings, lim = d.ceilings;
    const on = switchRow({
      title: 'Accept commands in my own chat',
      help: 'Only messages you write in the chat with your own number that start with the marker are read. Nothing else is read, kept or counted, and no other chat is looked at.',
      checked: s.enabled,
    });
    const marker = textField({
      label: `Marker (${lim.markerMinLength} to ${lim.markerMaxLength} characters)`,
      value: s.marker, maxlength: lim.markerMaxLength, autocomplete: 'off',
      help: 'Every command starts with it. No spaces, not only letters or digits, and a single character is not allowed. Example: !!',
    });
    const msg = el('div', { role: 'status', class: 'save-msg' });
    const save = button('Save self-chat commands', { kind: 'primary' });

    save.addEventListener('click', () => withBusy(save, async () => {
      mount(msg);
      marker.setError('');
      const v = marker.input.value;
      let problem = '';
      if (v.length < lim.markerMinLength || v.length > lim.markerMaxLength) problem = `Use ${lim.markerMinLength} to ${lim.markerMaxLength} characters. A single character is not allowed.`;
      else if (/\s/.test(v)) problem = 'The marker cannot contain spaces.';
      else if (/^[\p{L}\p{N}]+$/u.test(v)) problem = 'The marker cannot be only letters or digits. Include a symbol, for example !! or ##.';
      if (problem) { marker.setError(problem); return; }
      try {
        const res = await api.put(url, { enabled: on.input.checked, marker: v });
        build(res);
        const again = zone.querySelector('.save-msg');
        if (again) mount(again, banner('success', 'Saved', `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`));
        toast(res.settings.enabled ? 'Self-chat commands are on.' : 'Self-chat commands are off.');
      } catch (e) {
        mount(msg, banner('danger', 'Not saved', errorMessage(e)));
        toast(errorMessage(e), 'error');
      }
    }));

    const m = s.marker;
    const table = dataTable([
      { label: 'Command', render: (r) => r.usage.map((u) => m + u).join('  |  ') },
      { label: 'What it does', render: (r) => r.summary + (r.aliases.length ? ` Also: ${r.aliases.map((a) => m + a).join(', ')}.` : '') },
      { label: 'Example', render: (r) => r.examples.map((x) => m + x).join('  |  ') },
    ], d.commands);

    mount(zone, el('div', { class: 'stack' },
      el('div', { class: 'switch-list' }, on.row),
      marker.field, msg,
      el('div', { class: 'cluster' }, save),
      el('p', { class: 'muted', text: `Limits: ${lim.commandsPerHour} commands per hour and ${lim.repliesPerDay} replies per day. Replies are plain text in the same chat. Commands never message other people, change limits or settings other than the ones listed, or delete anything.` }),
      table));
  }

  await load();
  return c;
}

// ----- Card: Fix a chat that shows "Waiting for this message" -----
// Forgets the stored encryption session of ONE contact so a fresh one is negotiated on the
// next send. Never touches this number's own login or any other contact. Started by hand only.
async function repairCard(ctx) {
  const phone = textField({
    label: 'Phone number of the contact (digits with the country code)',
    placeholder: '254700000000', inputmode: 'numeric', maxlength: 32,
    help: 'Use this when messages you send to one contact keep showing "Waiting for this message" on their phone.',
  });
  const msg = el('div', { role: 'status', class: 'save-msg' });
  const go = button('Reset the session with this contact', { kind: 'secondary' });
  go.addEventListener('click', async () => {
    mount(msg);
    phone.setError('');
    const digits = phone.input.value.replace(/[\s\-().+]/g, '');
    if (!/^\d{7,15}$/.test(digits)) { phone.setError('Enter 7 to 15 digits, with the country code.'); return; }
    const ok = await confirmDialog({
      title: 'Reset the session with this contact?',
      message: 'Only the saved encryption session and the saved device list of this one contact are forgotten. This number stays linked, and no other contact is touched. A fresh session is set up the next time you send to them.',
      confirmLabel: 'Reset session',
    });
    if (!ok) return;
    await withBusy(go, async () => {
      try {
        const d = await api.post(conn(ctx.name, '/session-repair'), { chat: digits });
        mount(msg, banner('success', 'Done', d.note));
        toast('Session reset for this contact.');
      } catch (e) {
        mount(msg, banner('danger', 'Not done', errorMessage(e)));
        toast(errorMessage(e), 'error');
      }
    });
  });
  return card({
    title: 'Fix a chat that shows "Waiting for this message"',
    sub: 'Only for one contact at a time. Never changes your login.',
    body: el('div', { class: 'stack' }, phone.field, msg, el('div', { class: 'cluster' }, go)),
  });
}

// Add a new card to this tab by adding its builder here.
const CARDS = [batchingCard, takeoverCard, pausedCard, historyCard, selfcmdCard, repairCard];

export async function renderConversationsTab(ctx) {
  const root = el('div', { class: 'stack-lg' });
  // Built in order so the paused list exists before the settings card can refresh it.
  const nodes = [];
  for (const build of CARDS) nodes.push(await build(ctx));
  root.append(...nodes);
  return { node: root };
}
