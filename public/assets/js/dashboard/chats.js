// Chats: a list of conversations and the conversation itself. Two panes on wide
// screens; on phones the list and the conversation take turns, with a back button.

import {
  el, mount, button, card, pageHeader, emptyState, errorState, skeletonLines, toast, withBusy, confirmDialog,
  openModal, selectField, searchBox, filterChips, actionMenu, avatarInitials, fmtTime, fmtDateTime,
  runSafe, safetyResult,
} from '../shared/ui.js';
import { icon } from '../shared/icons.js';
import { api, conn, errorMessage } from './api.js';
import { openWorkspace, withConnection, loadSafety, usageFrom, historyNote, createPoller } from './workspace.js';

const FILTERS = [{ id: 'all', label: 'All' }, { id: 'direct', label: 'Direct' }, { id: 'groups', label: 'Groups' }, { id: 'archived', label: 'Archived' }];
const MUTE_CHOICES = [['8h', '8 hours'], ['1w', '1 week'], ['1y', '1 year']];
const MUTE_MS = { '8h': 8 * 3600e3, '1w': 7 * 24 * 3600e3, '1y': 364 * 24 * 3600e3 };
const MEDIA_LABEL = { image: 'Photo', video: 'Video', audio: 'Audio', document: 'Document', sticker: 'Sticker' };
const TYPE_LABEL = { location: 'Location', live_location: 'Live location', contact: 'Contact', contacts: 'Contacts', poll: 'Poll', video_note: 'Video message' };

function shortWhen(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(ms);
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
const numberOf = (jid) => String(jid || '').split('@')[0].split(':')[0];

export async function renderChats(openJid) {
  const ws = await openWorkspace('chats');
  const head = pageHeader({ title: 'Chats', sub: ws.name ? `Conversations of ${ws.name}.` : 'Conversations of a connection.' });
  if (ws.blocker) return { node: el('div', null, head, card({ body: ws.blocker })), title: 'Chats' };

  const name = ws.name;
  const state = { filter: 'all', search: '', chats: [], total: 0, selected: openJid || '', thread: null, file: null, sig: '' };
  let destroyed = false;

  // ----- list pane -----
  const listZone = el('div', { class: 'rows pane-scroll', 'aria-live': 'polite' });
  const search = searchBox({ label: 'Search chats', placeholder: 'Search by name or number', onInput: (v) => { state.search = v; loadList(true); } });
  const chips = filterChips(FILTERS, state.filter, (id) => { state.filter = id; loadList(true); }, 'Chat filter');
  const listPane = el('div', { class: 'pane-list' }, card({ flush: false, body: el('div', { class: 'stack' }, search.node, chips, listZone) }));

  function rowFor(c) {
    const flags = el('span', { class: 'row-flags' },
      c.pinned ? icon('pin', 'Pinned') : null, c.muted ? icon('bell-off', 'Muted') : null, c.archived ? icon('archive', 'Archived') : null);
    const b = el('button', { type: 'button', class: 'row row-link', 'aria-current': c.jid === state.selected ? 'true' : undefined },
      avatarInitials(c.name),
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: c.name }),
        el('div', { class: 'row-sub row-preview', text: c.preview ? `${c.previewFromMe ? 'You: ' : ''}${c.preview}` : 'No messages seen yet' })),
      el('div', { class: 'row-end' }, flags, c.unread ? el('span', { class: 'unread-dot', text: String(c.unread) }) : null, el('span', { text: shortWhen(c.lastAt) })));
    b.addEventListener('click', () => { window.location.hash = withConnection(`/chats/${encodeURIComponent(c.jid)}`, name); });
    return b;
  }

  function paintList() {
    if (!state.chats.length) {
      mount(listZone, emptyState({
        iconName: 'message-circle',
        title: state.search ? 'No chats match' : state.filter === 'archived' ? 'No archived chats' : 'No chats yet',
        text: state.search ? 'Try a different name or number.' : 'Chats show up here as messages arrive on this connection.',
      }));
      return;
    }
    mount(listZone, state.chats.map(rowFor));
  }

  async function loadList(showSkeleton) {
    if (showSkeleton) mount(listZone, skeletonLines(6));
    try {
      const qs = new URLSearchParams({ filter: state.filter, limit: '100' });
      if (state.search) qs.set('search', state.search);
      const d = await api.get(`${conn(name, '/chats/overview')}?${qs}`);
      if (destroyed) return '';
      state.chats = d.chats; state.total = d.total;
      const sig = JSON.stringify(d.chats.map((c) => [c.jid, c.lastAt, c.unread, c.pinned, c.muted, c.archived]));
      if (showSkeleton || sig !== state.sig) { state.sig = sig; paintList(); }
      return sig;
    } catch (e) {
      if (!destroyed && showSkeleton) mount(listZone, errorState(errorMessage(e), () => loadList(true)));
      throw e;
    }
  }

  // ----- thread pane -----
  const threadZone = el('div', { class: 'pane-scroll', 'aria-live': 'polite' });
  const resultZone = el('div');
  const usageZone = el('div');
  const threadHead = el('div', { class: 'thread-head' });
  const text = el('textarea', { class: 'textarea', rows: 1, placeholder: 'Write a message', 'aria-label': 'Message', maxlength: 4000 });
  const fileInput = el('input', { type: 'file', hidden: true, accept: 'image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.csv', 'aria-label': 'Attach a file' });
  const fileNote = el('div', { class: 'composer-file', hidden: true });
  const sendBtn = button('Send', { kind: 'primary', icon: 'send' });
  const attachBtn = button('Attach a file', { kind: 'secondary', iconOnly: true, icon: 'paperclip', onClick: () => fileInput.click() });
  const composer = el('div', { class: 'stack-sm' }, fileNote, el('div', { class: 'composer' }, attachBtn, text, sendBtn), fileInput);
  const threadPane = el('div', { class: 'pane-thread' });

  function setFile(f) {
    state.file = f || null;
    fileNote.hidden = !f;
    if (!f) { fileNote.replaceChildren(); fileInput.value = ''; return; }
    const rm = button('Remove the file', { kind: 'ghost', small: true, iconOnly: true, icon: 'x', onClick: () => setFile(null) });
    fileNote.replaceChildren(icon('paperclip'), el('span', { class: 'min-w0', text: `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB). The text above is sent as its caption.` }), rm);
  }
  fileInput.addEventListener('change', () => setFile(fileInput.files && fileInput.files[0]));

  function pickKind(f) {
    const t = f.type || '';
    if (t.startsWith('image/')) return 'image';
    if (t.startsWith('video/')) return 'video';
    if (t.startsWith('audio/')) return 'audio';
    return 'document';
  }

  async function send() {
    const body = text.value.trim();
    if (!state.selected) return;
    if (!body && !state.file) { toast('Write a message or attach a file first.', 'error'); return; }
    await withBusy(sendBtn, async () => {
      const f = state.file;
      const outcome = await runSafe(() => {
        if (!f) return api.post(conn(name, '/send/text'), { to: state.selected, text: body });
        const kind = pickKind(f);
        const form = new FormData();
        form.append('to', state.selected);
        if (kind !== 'audio' && body) form.append('caption', body);
        if (kind === 'document') form.append('filename', f.name);
        form.append('file', f, f.name);
        return api.upload(conn(name, `/send/${kind}`), form);
      });
      mount(resultZone, safetyResult(outcome));
      if (outcome.kind === 'sent' || outcome.kind === 'queued') { text.value = ''; setFile(null); }
      refreshUsage();
      if (outcome.kind === 'sent') setTimeout(() => loadThread(false), 800);
    });
  }
  sendBtn.addEventListener('click', send);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });

  async function refreshUsage() {
    const s = await loadSafety(name);
    if (destroyed) return;
    mount(usageZone, usageFrom(s, 'messagesPerDay', 'Messages today'));
  }

  function bubbleFor(m, isGroup) {
    const fileLine = m.media ? mediaLine(m) : null;
    const who = isGroup && !m.fromMe ? (m.senderName || numberOf(m.sender)) : null;
    const typeLabel = !m.media && TYPE_LABEL[m.type] ? el('div', { class: 'bubble-media' }, icon('info'), TYPE_LABEL[m.type]) : null;
    return el('div', { class: `bubble${m.fromMe ? ' is-mine' : ''}` },
      who ? el('div', { class: 'bubble-who', text: who }) : null,
      m.quotedId ? el('div', { class: 'bubble-quote', text: m.quotedText ? `Replying to: ${m.quotedText}` : 'Replying to an earlier message' }) : null,
      fileLine, typeLabel,
      m.text ? el('div', { class: 'bubble-text', text: m.text }) : null,
      m.reactions && m.reactions.length ? el('div', { class: 'bubble-reactions', 'aria-label': 'Reactions' }, m.reactions.map((r) => el('span', { text: r.emoji }))) : null,
      el('div', { class: 'bubble-meta', title: fmtDateTime(m.at), text: fmtTime(m.at) }));
  }

  function mediaLine(m) {
    const label = MEDIA_LABEL[m.media.kind] || 'File';
    const slot = el('span');
    const get = button('Get file', { kind: 'secondary', small: true, icon: 'download' });
    get.addEventListener('click', () => withBusy(get, async () => {
      try {
        const d = await api.post(conn(name, `/chats/${encodeURIComponent(state.selected)}/messages/${encodeURIComponent(m.id)}/media`));
        const a = el('a', { class: 'btn btn-primary btn-sm', href: d.media.url, target: '_blank', rel: 'noopener noreferrer', download: d.media.filename || '' }, icon('download'), 'Download');
        slot.replaceChildren(a, el('span', { class: 'fine-print', text: ' The link works for a few minutes.' }));
      } catch (e) { toast(errorMessage(e), 'error'); }
    }));
    slot.append(get);
    const size = m.media.size ? ` (${m.media.size > 1048576 ? `${(m.media.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(m.media.size / 1024))} KB`})` : '';
    return el('div', { class: 'bubble-media' }, icon(m.media.kind === 'image' ? 'image' : m.media.kind === 'video' ? 'video' : m.media.kind === 'audio' ? 'mic' : 'file'),
      el('span', { text: `${label}${m.media.fileName ? `: ${m.media.fileName}` : ''}${size}` }), slot);
  }

  function paintThread(d, keepScroll) {
    const near = threadZone.scrollHeight - threadZone.scrollTop - threadZone.clientHeight < 80;
    if (!d.messages.length) {
      mount(threadZone, emptyState({ iconName: 'message-circle', title: 'No messages seen yet', text: 'Only messages that arrived or were sent since this connection started can be shown here.' }));
      return;
    }
    const nodes = [];
    let day = '';
    for (const m of d.messages) {
      const key = new Date(m.at).toDateString();
      if (key !== day) { day = key; nodes.push(el('div', { class: 'fine-print center-stack', text: new Date(m.at).toLocaleDateString([], { dateStyle: 'medium' }) })); }
      nodes.push(bubbleFor(m, d.isGroup));
    }
    mount(threadZone, el('div', { class: 'thread' }, nodes));
    if (!keepScroll || near) threadZone.scrollTop = threadZone.scrollHeight;
  }

  async function loadThread(showSkeleton) {
    if (!state.selected) return '';
    if (showSkeleton) mount(threadZone, skeletonLines(6));
    try {
      const d = await api.get(`${conn(name, `/chats/${encodeURIComponent(state.selected)}/conversation`)}?limit=50`);
      if (destroyed) return '';
      state.thread = d;
      if (showSkeleton) paintHead();
      const sig = `${d.returned}:${d.messages.length ? d.messages[d.messages.length - 1].id : ''}:${d.messages.reduce((n, m) => n + m.reactions.length, 0)}`;
      if (showSkeleton || sig !== state.threadSig) { state.threadSig = sig; paintThread(d, !showSkeleton); }
      return sig;
    } catch (e) {
      if (!destroyed && showSkeleton) mount(threadZone, errorState(errorMessage(e), () => loadThread(true)));
      throw e;
    }
  }

  // ----- actions menu -----
  const current = () => state.chats.find((c) => c.jid === state.selected) || { jid: state.selected, name: state.thread ? state.thread.name : numberOf(state.selected) };
  async function act(label, work) {
    try { await work(); toast(label); await loadList(false); paintHead(); } catch (e) { toast(errorMessage(e), 'error'); }
  }
  function chooseMute() {
    const sel = selectField({ label: 'Mute for', options: MUTE_CHOICES, value: '8h' });
    const go = button('Mute', { kind: 'primary' });
    const cancel = button('Cancel', { kind: 'secondary' });
    const m = openModal({ title: 'Mute this chat', body: el('div', { class: 'stack' }, sel.field), footer: [cancel, go] });
    cancel.addEventListener('click', () => m.close());
    go.addEventListener('click', () => withBusy(go, async () => {
      await act('Chat muted.', () => api.put(conn(name, `/chats/${encodeURIComponent(state.selected)}/mute`), { mute: true, muteEndTime: Date.now() + MUTE_MS[sel.select.value] }));
      m.close();
    }));
  }
  function menuNode() {
    const c = current();
    return actionMenu({
      label: 'Chat actions',
      items: [
        { label: 'Mark read', icon: 'check-check', onClick: markRead },
        { label: c.pinned ? 'Unpin' : 'Pin', icon: 'pin', onClick: () => act(c.pinned ? 'Chat unpinned.' : 'Chat pinned.', () => api.put(conn(name, `/chats/${encodeURIComponent(state.selected)}/pin`), { pin: !c.pinned })) },
        c.muted
          ? { label: 'Unmute', icon: 'bell-off', onClick: () => act('Chat unmuted.', () => api.put(conn(name, `/chats/${encodeURIComponent(state.selected)}/mute`), { mute: false })) }
          : { label: 'Mute', icon: 'bell-off', onClick: chooseMute },
        { label: c.archived ? 'Unarchive' : 'Archive', icon: 'archive', onClick: () => act(c.archived ? 'Chat unarchived.' : 'Chat archived.', () => api.put(conn(name, `/chats/${encodeURIComponent(state.selected)}/archive`), { archive: !c.archived })) },
        { label: 'Delete chat', icon: 'trash', danger: true, onClick: removeChat },
      ],
    });
  }
  async function markRead() {
    const msgs = state.thread ? state.thread.messages.filter((m) => !m.fromMe) : [];
    const last = msgs[msgs.length - 1];
    if (!last) { toast('There is no incoming message to mark as read.', 'error'); return; }
    await act('Marked as read.', () => api.post(conn(name, `/chats/${encodeURIComponent(state.selected)}/read`), { messageId: last.id, participant: last.sender || undefined }));
  }
  async function removeChat() {
    const ok = await confirmDialog({ title: 'Delete this chat?', message: 'The chat is removed from the linked phone and its linked devices. This cannot be undone.', confirmLabel: 'Delete chat', danger: true });
    if (!ok) return;
    try {
      await api.del(conn(name, `/chats/${encodeURIComponent(state.selected)}`));
      toast('Chat deleted.');
      window.location.hash = withConnection('/chats', name);
    } catch (e) { toast(errorMessage(e), 'error'); }
  }

  function paintHead() {
    if (!state.selected) { threadHead.replaceChildren(); return; }
    const c = current();
    const back = el('a', { class: 'btn btn-ghost btn-icon thread-back', href: withConnection('/chats', name), 'aria-label': 'Back to the chat list' }, icon('chevron-left'));
    threadHead.replaceChildren(back, avatarInitials(c.name),
      el('div', { class: 'row-main' }, el('div', { class: 'row-title', text: c.name }), el('div', { class: 'row-sub', text: c.number || (c.isGroup ? 'Group' : '') })),
      menuNode());
  }

  // ----- assemble -----
  const split = el('div', { class: `split${state.selected ? ' is-open' : ''}` }, listPane, threadPane);
  function paintThreadPane() {
    if (!state.selected) {
      mount(threadPane, card({ body: emptyState({ iconName: 'message-circle', title: 'Select a chat', text: 'Pick a conversation from the list to read it and reply.' }) }));
      return;
    }
    mount(threadPane, card({ body: el('div', { class: 'stack' }, threadHead, threadZone, usageZone, resultZone, composer) }));
  }
  paintThreadPane();

  const root = el('div', null, head, el('div', { class: 'stack' }, historyNote(), split));
  loadList(true).then(() => { paintHead(); }).catch(() => {});
  if (state.selected) { loadThread(true).catch(() => {}); refreshUsage(); }

  const poller = createPoller(async () => {
    const a = await loadList(false);
    const b = state.selected ? await loadThread(false) : '';
    paintHeadIfChanged();
    return `${a}|${b}`;
  });
  let headSig = '';
  function paintHeadIfChanged() { const c = current(); const s = `${c.pinned}${c.muted}${c.archived}${c.name}`; if (s !== headSig) { headSig = s; paintHead(); } }
  poller.start();

  return { node: root, title: 'Chats', destroy: () => { destroyed = true; poller.stop(); } };
}
