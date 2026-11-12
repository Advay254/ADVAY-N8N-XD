// View once: photos, videos and voice notes sent as "view once", kept in your S3 bucket for 24 hours after
// they were sent. Thumbnail grid, preview, download and delete. Off until switched on per connection.

import {
  el, mount, button, card, pageHeader, emptyState, errorState, skeletonLines, toast, withBusy, confirmDialog,
  openModal, switchRow, tabs, banner, badge, avatarInitials, fmtDateTime,
} from '../shared/ui.js';
import { icon } from '../shared/icons.js';
import { api, conn, errorMessage, BASE } from './api.js';
import { openWorkspace, withConnection } from './workspace.js';


// Styles for this page only, added once when the page first opens (they use the design tokens).
const STYLE = `
.vo-card { padding: 0; overflow: hidden; gap: var(--space-8); }
.vo-card > :not(.vo-thumb) { margin-inline: var(--space-16); }
.vo-card > :last-child { margin-bottom: var(--space-16); }
.vo-thumb { position: relative; aspect-ratio: 4 / 3; background: var(--primary-soft); cursor: pointer; overflow: hidden; }
.vo-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.vo-ph { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
.vo-kind { position: absolute; top: var(--space-8); left: var(--space-8); }
.vo-media { display: block; max-width: 100%; max-height: 60vh; margin-inline: auto; border-radius: var(--radius-card); background: var(--primary-soft); }
.vo-audio { width: 100%; }`;
function ensureStyle() {
  if (document.getElementById('vo-style')) return;
  const st = document.createElement('style'); st.id = 'vo-style'; st.textContent = STYLE; document.head.append(st);
}

const TABS = [{ id: 'all', label: 'All' }, { id: 'image', label: 'Photos' }, { id: 'video', label: 'Videos' }, { id: 'audio', label: 'Voice notes' }];
const KIND = { image: ['Photo', 'image'], video: ['Video', 'video'], audio: ['Voice note', 'mic'] };

const left = (iso) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Deleting now';
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `Deleted in ${h} h ${m} min` : `Deleted in ${m} min`;
};
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export async function renderViewOnce(tabId) {
  ensureStyle();
  const ws = await openWorkspace('view once');
  const active = TABS.some((t) => t.id === tabId) ? tabId : 'all';
  const head = pageHeader({ title: 'View once', sub: ws.name ? `View once photos, videos and voice notes received by ${ws.name}.` : 'View once media.' });
  if (ws.blocker) return { node: el('div', null, head, card({ body: ws.blocker })), title: 'View once' };
  const name = ws.name;
  let destroyed = false;
  let timer = null;
  const url = (suffix) => `${BASE}${conn(name, `/viewonce${suffix}`)}`;

  const top = el('div', { class: 'stack' });
  const zone = el('div', { class: 'stack' });
  const bar = tabs(TABS, active, (id) => { window.location.hash = withConnection(`/view-once/${id}`, name); });
  let items = [];

  async function loadSettings() {
    try {
      const s = await api.get(conn(name, '/viewonce/settings'));
      const sw = switchRow({
        title: 'Keep view once media', checked: s.enabled,
        help: `When on, a view once photo, video or voice note is downloaded the moment it arrives and kept in your S3 bucket for ${s.keepHours} hours after it was sent. Then it is deleted for good. Only people logged in to this dashboard can open it. Turn it on only where you have the right to keep what people send you.`,
        onChange: async (on) => {
          try { await api.put(conn(name, '/viewonce/settings'), { enabled: on }); toast(on ? 'View once capture is on.' : 'View once capture is off.'); loadSettings(); loadItems(); }
          catch (e) { sw.input.checked = !on; toast(errorMessage(e), 'error'); }
        } });
      mount(top, sw.row,
        s.s3Ready ? null : banner('danger', 'S3 storage is off', 'View once files are kept in your S3 bucket. Turn on S3 storage in Settings (and press Test connection), otherwise nothing can be kept.'),
        s.enabled ? null : banner('info', 'Capture is off', 'Nothing is kept until you switch it on. It only catches view once media that arrives while it is on, because WhatsApp lets the sender delete it as soon as it is opened.'));
    } catch (e) { mount(top, errorState(errorMessage(e), loadSettings)); }
  }

  function thumbBox(it) {
    const [label, ic] = KIND[it.kind] || ['File', 'image'];
    const box = el('div', { class: 'vo-thumb', role: 'img', 'aria-label': label });
    if (it.hasThumb) {
      const img = el('img', { src: url(`/${it.id}/thumb`), alt: '', loading: 'lazy', decoding: 'async' });
      img.addEventListener('error', () => { img.remove(); box.append(placeholder(ic)); });
      box.append(img);
    } else box.append(placeholder(ic));
    box.append(el('span', { class: 'vo-kind' }, badge(label, 'neutral')));
    return box;
  }
  const placeholder = (ic) => el('div', { class: 'vo-ph' }, el('span', { class: 'empty-icon' }, icon(ic)));

  function who(it) { return it.sender.name || (it.sender.phone ? `+${it.sender.phone}` : 'Unknown sender'); }

  async function del(it) {
    const yes = await confirmDialog({ title: 'Delete this now?', message: 'It is deleted for good, with its thumbnail. It would be deleted automatically at the time shown anyway.', confirmLabel: 'Delete', danger: true });
    if (!yes) return false;
    try { await api.del(conn(name, `/viewonce/${it.id}`)); toast('Deleted.'); await loadItems(); return true; }
    catch (e) { toast(errorMessage(e), 'error'); return false; }
  }

  function preview(it) {
    const src = url(`/${it.id}/file`);
    let media;
    if (it.kind === 'image') media = el('img', { class: 'vo-media', src, alt: 'View once photo' });
    else if (it.kind === 'video') media = el('video', { class: 'vo-media', src, controls: true, playsinline: true, preload: 'metadata' });
    else media = el('audio', { class: 'vo-audio', src, controls: true, preload: 'metadata' });
    const dl = el('a', { class: 'btn btn-primary', href: `${src}?download=1` }, 'Download');
    const rm = button('Delete now', { kind: 'secondary', icon: 'trash' });
    const m = openModal({
      title: `${KIND[it.kind] ? KIND[it.kind][0] : 'File'} from ${who(it)}`, wide: true,
      body: el('div', { class: 'stack' }, media,
        it.caption ? el('p', { text: it.caption }) : null,
        el('div', { class: 'row-sub', text: `${it.chat.isGroup ? `Group: ${it.chat.name}` : 'Private chat'}. Sent ${fmtDateTime(it.sentAt)}. ${left(it.expiresAt)}. ${size(it.size)}.` })),
      footer: [rm, dl],
      onClose: () => { if (media.pause) media.pause(); },
    });
    rm.addEventListener('click', async () => { if (await del(it)) m.close(); });
  }

  function cardFor(it) {
    const open = button('Preview', { kind: 'primary', small: true, icon: 'eye', onClick: () => preview(it) });
    const dl = el('a', { class: 'btn btn-secondary btn-sm', href: url(`/${it.id}/file?download=1`), 'aria-label': 'Download' }, 'Download');
    const rm = button('Delete', { kind: 'ghost', small: true, icon: 'trash', onClick: () => del(it) });
    const t = thumbBox(it);
    t.addEventListener('click', () => preview(it));
    return el('div', { class: 'status-card vo-card' }, t,
      el('div', { class: 'cluster' }, avatarInitials(who(it)), el('div', { class: 'min-w0' },
        el('div', { class: 'row-title', text: who(it) }),
        el('div', { class: 'row-sub', text: it.chat.isGroup ? `Group: ${it.chat.name}` : 'Private chat' }))),
      el('div', { class: 'row-sub', text: `Sent ${fmtDateTime(it.sentAt)}` }),
      el('div', { class: 'vo-left row-sub', 'data-exp': it.expiresAt, text: left(it.expiresAt) }),
      el('div', { class: 'cluster' }, open, dl, rm));
  }

  async function loadItems() {
    if (destroyed) return;
    try {
      const r = await api.get(`${conn(name, '/viewonce')}?${active === 'all' ? '' : `kind=${active}&`}limit=200`);
      if (destroyed) return;
      items = r.items;
      if (!items.length) { mount(zone, emptyState({ iconName: 'eye', title: 'Nothing kept yet', text: 'View once photos, videos and voice notes appear here while capture is on. Each is deleted 24 hours after it was sent.' })); return; }
      mount(zone, el('div', { class: 'grid grid-cards' }, items.map(cardFor)));
    } catch (e) { mount(zone, errorState(errorMessage(e), loadItems)); }
  }

  mount(zone, skeletonLines(5));
  loadSettings(); loadItems();
  timer = setInterval(() => {
    document.querySelectorAll('.vo-left').forEach((n) => { n.textContent = left(n.getAttribute('data-exp')); });
  }, 30000);
  const reload = setInterval(loadItems, 60000);

  return { node: el('div', { class: 'stack' }, head, card({ body: top }), bar, el('div', { id: 'tabpanel', role: 'tabpanel', 'aria-labelledby': `tab-${active}` }, zone)),
    title: 'View once', destroy: () => { destroyed = true; clearInterval(timer); clearInterval(reload); } };
}
