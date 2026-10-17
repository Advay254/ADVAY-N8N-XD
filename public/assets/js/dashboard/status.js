// Status: the feed of statuses this connection received, posting a status, and
// the read-receipts privacy setting that decides whether views reach the poster.

import {
  el, mount, button, card, pageHeader, emptyState, errorState, skeletonLines, toast, withBusy, confirmDialog,
  openModal, textField, textareaField, selectField, switchRow, tabs, banner, badge, avatarInitials, fmtDateTime,
  runSafe, safetyResult,
} from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { openWorkspace, withConnection, loadSafety, usageFrom, historyNote } from './workspace.js';

const TABS = [{ id: 'feed', label: 'Feed' }, { id: 'post', label: 'Post' }, { id: 'privacy', label: 'Privacy' }];
const TYPE_LABEL = { text: 'Text', image: 'Photo', video: 'Video', audio: 'Audio', document: 'Document' };
// Background choices come from the design tokens. White text stays readable on all of them.
const SWATCHES = [['--primary', 'Green'], ['--dark', 'Dark green'], ['--info-ink', 'Blue'], ['--danger-ink', 'Red'], ['--warning-ink', 'Brown'], ['--success-ink', 'Forest']];
const tokenHex = (t) => getComputedStyle(document.documentElement).getPropertyValue(t).trim();
const hostOf = (jid) => String(jid || '').split('@')[0].split(':')[0];

export async function renderStatus(tabId) {
  const ws = await openWorkspace('status');
  const active = TABS.some((t) => t.id === tabId) ? tabId : 'feed';
  const head = pageHeader({ title: 'Status', sub: ws.name ? `Status updates for ${ws.name}.` : 'Status updates for a connection.' });
  if (ws.blocker) return { node: el('div', null, head, card({ body: ws.blocker })), title: 'Status' };
  const name = ws.name;
  let destroyed = false;

  const panel = el('div', { id: 'tabpanel', role: 'tabpanel', 'aria-labelledby': `tab-${active}` });
  const bar = tabs(TABS, active, (id) => { window.location.hash = withConnection(`/status/${id}`, name); });

  // ----- feed -----
  function feedTab() {
    const zone = el('div', { class: 'stack' });
    const usage = el('div', { class: 'stack-sm' });
    const done = new Set();   // actions already taken in this page, so they are not offered twice
    async function fillUsage() { const s = await loadSafety(name); if (!destroyed) mount(usage, usageFrom(s, 'statusViewsPerDay', 'Views in the last 24 hours'), usageFrom(s, 'statusInteractionsPerDay', 'Likes, reactions and replies in the last 24 hours')); }

    async function load() {
      mount(zone, skeletonLines(5));
      try {
        const [rec, auto, priv] = await Promise.all([
          api.get(`${conn(name, '/status/received')}?limit=50`),
          api.get(`${conn(name, '/autostatus/recent')}?limit=200`).catch(() => ({ actions: [] })),
          api.get(conn(name, '/status/privacy')).catch(() => null),
        ]);
        if (destroyed) return;
        const handled = new Map((auto.actions || []).map((a) => [a.statusId, a]));
        const items = rec.statuses.filter((s) => s.type !== 'protocol' && s.messageId);
        const notes = [];
        if (priv && priv.enabled === false) notes.push(banner('warning', 'Read receipts are off', 'With read receipts off, views and reactions you send on statuses never reach the person who posted them. Turn them on in the Privacy tab. This also turns on blue ticks in chats.'));
        notes.push(historyNote());
        if (!items.length) {
          mount(zone, ...notes, emptyState({ iconName: 'circle-dashed', title: 'No statuses received yet', text: 'Statuses posted by your contacts appear here while this connection is running.' }), usage);
          fillUsage();
          return;
        }
        mount(zone, ...notes, el('div', { class: 'grid grid-cards' }, items.map((s) => statusCard(s, handled.get(s.messageId)))), usage);
        fillUsage();
      } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
    }

    function statusCard(s, auto) {
      const who = s.pushName || s.senderPhone || hostOf(s.sender);
      const out = el('div');
      const viewed = (auto && auto.viewedAt) || done.has(`view:${s.messageId}`);
      const liked = (auto && auto.likedAt) || done.has(`like:${s.messageId}`);
      const badges = el('div', { class: 'cluster' },
        auto && auto.viewedAt ? badge('Viewed automatically', 'info') : null,
        auto && auto.likedAt ? badge('Liked automatically', 'info') : null);
      const act = async (btn, key, work) => {
        await withBusy(btn, async () => {
          const o = await runSafe(work);
          mount(out, safetyResult(o), o.data && o.data.warning ? banner('warning', 'Read receipts are off', o.data.warning) : null);
          if (o.kind === 'sent') { done.add(`${key}:${s.messageId}`); btn.hidden = true; }
          fillUsage();
        });
      };
      const buttons = el('div', { class: 'cluster' });
      if (!viewed) {
        const v = button('View', { kind: 'secondary', small: true, icon: 'eye' });
        v.addEventListener('click', () => act(v, 'view', () => api.post(conn(name, '/status/view'), { messageId: s.messageId, participant: s.sender })));
        buttons.append(v);
      }
      if (!liked) {
        const l = button('Like', { kind: 'secondary', small: true, icon: 'heart' });
        l.addEventListener('click', () => act(l, 'like', () => api.post(conn(name, '/status/like'), { statusOwnerJid: s.sender, messageId: s.messageId })));
        buttons.append(l);
      }
      buttons.append(
        button('React', { kind: 'secondary', small: true, icon: 'smile', onClick: () => openReact(s, who, out) }),
        button('Reply', { kind: 'secondary', small: true, icon: 'reply', onClick: () => openReply(s, who, out) }));
      const mediaSlot = el('div');
      if (s.type !== 'text' && TYPE_LABEL[s.type]) {
        const get = button('Get file', { kind: 'secondary', small: true, icon: 'download' });
        get.addEventListener('click', () => withBusy(get, async () => {
          try {
            const d = await api.post(conn(name, `/status/received/${encodeURIComponent(s.messageId)}/media`));
            mount(mediaSlot, el('a', { class: 'btn btn-primary btn-sm', href: d.media.url, target: '_blank', rel: 'noopener noreferrer', download: d.media.filename || '' }, 'Download'), el('span', { class: 'fine-print', text: ' The link works for a few minutes.' }));
          } catch (e) { toast(errorMessage(e), 'error'); }
        }));
        mediaSlot.append(get);
      }
      return el('div', { class: 'status-card' },
        el('div', { class: 'cluster' }, avatarInitials(who), el('div', { class: 'min-w0' }, el('div', { class: 'row-title', text: who }), el('div', { class: 'row-sub', text: `${TYPE_LABEL[s.type] || s.type}, ${fmtDateTime(s.timestamp)}` }))),
        s.text ? el('p', { text: s.text }) : null, mediaSlot, badges, buttons, out);
    }

    function openReact(s, who, out) {
      const f = textField({ label: 'Reaction', placeholder: 'Type or paste a reaction', maxlength: 16, help: `Sent to ${who}. Use your keyboard to type or paste any single reaction.` });
      const go = button('Send reaction', { kind: 'primary' });
      const cancel = button('Cancel', { kind: 'secondary' });
      const m = openModal({ title: 'React to this status', body: el('div', { class: 'stack' }, f.field), footer: [cancel, go] });
      cancel.addEventListener('click', () => m.close());
      go.addEventListener('click', async () => {
        const v = f.input.value.trim();
        if (!v) { f.setError('Type or paste a reaction first.'); return; }
        await withBusy(go, async () => {
          const o = await runSafe(() => api.post(conn(name, '/status/react'), { statusOwnerJid: s.sender, messageId: s.messageId, emoji: v }));
          mount(out, safetyResult(o), o.data && o.data.warning ? banner('warning', 'Read receipts are off', o.data.warning) : null);
          m.close(); fillUsage();
        });
      });
    }
    function openReply(s, who, out) {
      const f = textareaField({ label: 'Reply', rows: 3, help: `Sent to ${who} as a message that quotes their status. Reply to people who expect to hear from you.` });
      const go = button('Send reply', { kind: 'primary', icon: 'send' });
      const cancel = button('Cancel', { kind: 'secondary' });
      const m = openModal({ title: 'Reply to this status', body: el('div', { class: 'stack' }, f.field), footer: [cancel, go] });
      cancel.addEventListener('click', () => m.close());
      go.addEventListener('click', async () => {
        const v = f.input.value.trim();
        if (!v) { f.setError('Write a reply first.'); return; }
        await withBusy(go, async () => {
          const o = await runSafe(() => api.post(conn(name, '/status/reply'), { statusOwnerJid: s.sender, messageId: s.messageId, text: v }));
          mount(out, safetyResult(o));
          m.close(); fillUsage();
        });
      });
    }
    load();
    return el('div', { class: 'stack' }, zone);
  }

  // ----- post -----
  function postTab() {
    const usage = el('div', { class: 'stack-sm' });
    const fillUsage = async () => { const s = await loadSafety(name); if (!destroyed) mount(usage, usageFrom(s, 'statusPostsPerDay', 'Status posts today')); };
    const out = el('div');

    // text status
    let color = tokenHex(SWATCHES[0][0]);
    const text = textareaField({ label: 'Text', rows: 4, help: 'Up to 700 characters.' });
    const font = selectField({ label: 'Font style', options: [['0', 'Style 1'], ['1', 'Style 2'], ['2', 'Style 3'], ['3', 'Style 4'], ['4', 'Style 5'], ['5', 'Style 6']], value: '0', help: 'WhatsApp decides how each style looks.' });
    const preview = el('div', { class: 'status-preview', text: 'Your text appears here' });
    preview.style.background = `var(${SWATCHES[0][0]})`;
    const swatchBtns = SWATCHES.map(([tok, label], i) => {
      const b = el('button', { type: 'button', class: 'swatch', 'aria-label': label, 'aria-pressed': i === 0 ? 'true' : 'false' });
      b.style.background = `var(${tok})`;
      b.addEventListener('click', () => { color = tokenHex(tok); preview.style.background = `var(${tok})`; swatchBtns.forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false')); });
      return b;
    });
    text.input.addEventListener('input', () => { preview.textContent = text.input.value || 'Your text appears here'; });
    const postText = button('Post text status', { kind: 'primary', icon: 'send' });
    postText.addEventListener('click', async () => {
      const v = text.input.value.trim();
      if (!v) { text.setError('Write some text first.'); return; }
      await withBusy(postText, async () => {
        const o = await runSafe(() => api.post(conn(name, '/status/text'), { text: v, backgroundColor: color, font: Number(font.select.value) }));
        mount(out, safetyResult(o));
        if (o.kind === 'sent' || o.kind === 'queued') text.input.value = '';
        fillUsage();
      });
    });

    // image or video status
    const kind = selectField({ label: 'Type', options: [['image', 'Image'], ['video', 'Video']], value: 'image' });
    const file = el('input', { class: 'input', type: 'file', accept: 'image/*,video/*', 'aria-label': 'Choose a file' });
    const url = textField({ label: 'Or a file address', placeholder: 'https://example.com/photo.jpg', type: 'url', help: 'The server downloads it. Use this instead of choosing a file.' });
    const caption = textareaField({ label: 'Caption', rows: 2, help: 'Optional, up to 700 characters.' });
    const postMedia = button('Post status', { kind: 'primary', icon: 'send' });
    file.addEventListener('change', () => { const f = file.files && file.files[0]; if (f) kind.select.value = f.type.startsWith('video/') ? 'video' : 'image'; });
    postMedia.addEventListener('click', async () => {
      const f = file.files && file.files[0];
      const u = url.input.value.trim();
      if (!f && !u) { url.setError('Choose a file or enter a file address.'); return; }
      await withBusy(postMedia, async () => {
        const path = `/status/${kind.select.value}`;
        const o = await runSafe(() => {
          if (f) { const form = new FormData(); form.append('file', f, f.name); if (caption.input.value.trim()) form.append('caption', caption.input.value.trim()); return api.upload(conn(name, path), form); }
          return api.post(conn(name, path), { url: u, caption: caption.input.value.trim() });
        });
        mount(out, safetyResult(o));
        if (o.kind === 'sent' || o.kind === 'queued') { file.value = ''; url.input.value = ''; caption.input.value = ''; }
        fillUsage();
      });
    });

    fillUsage();
    return el('div', { class: 'stack-lg' },
      banner('info', 'Who sees it', 'A status reaches the contacts this connection knows about. Post sparingly: posting many statuses in a day is limited.'),
      card({ title: 'Text status', body: el('div', { class: 'stack' }, text.field, el('div', { class: 'stack-sm' }, el('div', { class: 'label', text: 'Background colour' }), el('div', { class: 'swatches' }, swatchBtns)), font.field, preview, postText) }),
      card({ title: 'Image or video status', body: el('div', { class: 'stack' }, kind.field, el('div', { class: 'field' }, el('label', { class: 'label', text: 'Choose a file' }), file), url.field, caption.field, postMedia) }),
      out, usage);
  }

  // ----- privacy -----
  function privacyTab() {
    const zone = el('div');
    async function load() {
      mount(zone, skeletonLines(4));
      try {
        const d = await api.get(conn(name, '/status/privacy'));
        if (destroyed) return;
        const sw = switchRow({ title: 'Read receipts', help: d.enabled ? 'On: people see when you read their messages and statuses.' : 'Off: nobody sees when you read, and status views do not reach the poster.', checked: d.enabled });
        sw.input.addEventListener('change', async () => {
          const want = sw.input.checked;
          const ok = await confirmDialog({
            title: want ? 'Turn read receipts on?' : 'Turn read receipts off?',
            message: want ? 'Blue ticks turn on in chats too, because WhatsApp has one setting for chats and statuses.' : 'Blue ticks turn off in chats too, and status views stop reaching the people who posted them.',
            confirmLabel: want ? 'Turn on' : 'Turn off',
          });
          if (!ok) { sw.input.checked = !want; return; }
          try { await api.post(conn(name, '/status/privacy/read-receipts'), { enabled: want }); toast('Read receipts updated.'); load(); }
          catch (e) { sw.input.checked = !want; toast(errorMessage(e), 'error'); }
        });
        mount(zone, el('div', { class: 'stack' },
          el('div', { class: 'cluster' }, d.enabled ? badge('Read receipts on', 'success') : badge('Read receipts off', 'warning')),
          el('p', { text: 'WhatsApp has one Read receipts setting for the whole account. It covers chats and statuses together, so it cannot be turned on for one and off for the other.' }),
          el('div', { class: 'switch-list' }, sw.row),
          d.enabled ? null : banner('warning', 'Status views are not reaching people', d.warning || 'Views and reactions on statuses appear to succeed here but are never shown to the poster while this is off.')));
      } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
    }
    load();
    return card({ title: 'Read receipts', body: zone });
  }

  const renderers = { feed: feedTab, post: postTab, privacy: privacyTab };
  mount(panel, renderers[active]());
  return { node: el('div', null, head, bar, panel), title: 'Status', destroy: () => { destroyed = true; } };
}
