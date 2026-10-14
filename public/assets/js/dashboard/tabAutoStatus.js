// Auto status tab: automatic status viewing and liking. Every ceiling is the
// one the server enforces; the server stays the authority.

import { el, button, card, statTile, switchRow, textField, textareaField, selectField, banner, badge, emptyState, errorState, skeletonLines, withBusy, mount, toast, fmtDateTime, fmtRelative } from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';

function browserTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}
const hourLabel = (h) => `${String(h % 24).padStart(2, '0')}:00`;
const STATE_BADGE = { viewed: ['Viewed', 'success'], liked: ['Viewed and liked', 'success'], skipped: ['Skipped', 'neutral'], cancelled: ['Cancelled', 'neutral'], failed: ['Failed', 'danger'], pending: ['Waiting', 'info'] };

export async function renderAutoStatusTab(ctx) {
  const { name } = ctx;
  const url = (s) => conn(name, `/autostatus${s}`);
  const root = el('div', { class: 'stack-lg' });
  const summaryZone = el('div', { class: 'stack' });
  const recentZone = el('div');
  let saved = null;
  let ceilings = null;

  // ----- Settings form -----
  const view = switchRow({ title: 'View statuses automatically', help: 'Views statuses your contacts post, one at a time, with random gaps, during your active hours.' });
  const like = switchRow({ title: 'Like statuses automatically', help: 'Sometimes likes a status after viewing it. Never more than one like per person per day.' });
  const chance = textField({ label: 'Like chance (percent)', type: 'number', inputmode: 'numeric', min: 0, max: 100, help: '' });
  const delay = textField({ label: 'Longest delay before viewing (minutes)', type: 'number', inputmode: 'numeric', min: 15, max: 360, help: '' });
  const startSel = selectField({ label: 'Active from', options: Array.from({ length: 24 }, (_, h) => [String(h), hourLabel(h)]), value: '7' });
  const endSel = selectField({ label: 'Active until', options: Array.from({ length: 24 }, (_, h) => [String(h + 1), hourLabel(h + 1)]), value: '23' });
  const tz = textField({ label: 'Timezone', placeholder: 'Africa/Nairobi', help: 'A timezone name such as Africa/Nairobi or Europe/London.' });
  const ignore = textareaField({ label: 'Ignore list', rows: 4, placeholder: '254712345678', help: 'Phone numbers whose statuses are never viewed. One per line, digits only with the country code.' });
  const saveMsg = el('div', { role: 'status', class: 'save-msg' });
  const save = button('Save auto status', { kind: 'primary' });

  view.input.addEventListener('change', () => {
    if (view.input.checked && saved && !saved.timezoneSet && (!tz.input.value.trim() || tz.input.value.trim() === 'UTC')) tz.input.value = browserTimezone();
  });

  function fill(s, c) {
    saved = s; ceilings = c;
    view.input.checked = !!s.autoView; like.input.checked = !!s.autoLike;
    chance.input.value = s.likeChance; chance.input.max = c.likeChanceMax;
    chance.field.querySelector('.label').textContent = `Like chance (percent, up to ${c.likeChanceMax})`;
    delay.input.value = s.maxDelayMinutes; delay.input.min = c.longestDelayMinMinutes; delay.input.max = c.longestDelayMaxMinutes;
    delay.field.querySelector('.label').textContent = `Longest delay before viewing (minutes, ${c.longestDelayMinMinutes} to ${c.longestDelayMaxMinutes})`;
    startSel.select.value = String(s.activeStartHour); endSel.select.value = String(s.activeEndHour);
    tz.input.value = s.timezone === 'UTC' && !s.timezoneSet ? '' : s.timezone;
    ignore.input.value = (s.ignore || []).join('\n');
  }

  function renderSummary(d) {
    const parts = [];
    parts.push(d.active
      ? banner('success', 'Active', 'Statuses are being viewed automatically.')
      : banner('info', 'Not active', (d.reason && d.reason.text) || 'The feature is switched off.'));
    if (d.readReceiptsWarning) parts.push(banner('warning', 'Read receipts are off', d.readReceiptsWarning));
    parts.push(el('div', { class: 'grid grid-stats' },
      statTile('Viewed today', String(d.today.views)), statTile('Liked today', String(d.today.likes)),
      statTile('Skipped today', String(d.today.skipped)), statTile('Failed today', String(d.today.failed)),
      statTile('Waiting', String(d.pending), d.likesWaiting ? `${d.likesWaiting} like${d.likesWaiting === 1 ? '' : 's'} waiting` : ''),
      statTile('Next action', d.nextActionAt ? fmtRelative(d.nextActionAt) : 'None', d.nextActionAt ? fmtDateTime(d.nextActionAt) : '')));
    mount(summaryZone, parts);
  }

  async function loadSummary() {
    try {
      const d = await api.get(url('/summary'));
      fill(d.settings, d.ceilings);
      renderSummary(d);
    } catch (e) { mount(summaryZone, errorState(errorMessage(e), loadSummary)); }
  }
  async function loadRecent() {
    mount(recentZone, skeletonLines(3));
    try {
      const d = await api.get(`${url('/recent')}?limit=30`);
      if (!d.actions.length) { mount(recentZone, emptyState({ iconName: 'eye', title: 'No automatic actions yet', text: 'Statuses viewed or liked automatically appear here. Entries are kept for up to 25 hours.' })); return; }
      mount(recentZone, el('div', { class: 'rows' }, d.actions.map((a) => {
        const [label, kind] = STATE_BADGE[a.state] || [a.state, 'neutral'];
        return el('div', { class: 'row' },
          el('div', { class: 'row-main' }, el('div', { class: 'row-title mono', text: a.posterPhone ? `+${a.posterPhone}` : 'Unknown contact' }), el('div', { class: 'row-sub', text: a.reason || `Posted ${fmtRelative(a.postedAt)}` })),
          el('div', { class: 'row-end' }, badge(label, kind), el('span', { text: fmtRelative(a.updatedAt) })));
      })));
    } catch (e) { mount(recentZone, errorState(errorMessage(e), loadRecent)); }
  }

  save.addEventListener('click', () => withBusy(save, async () => {
    if (!saved) { toast('The settings are still loading. Try again in a moment.', 'error'); return; }
    mount(saveMsg);
    const c = ceilings;
    let bad = false;
    const check = (f, v, lo, hi, what) => { const ok = Number.isInteger(v) && v >= lo && v <= hi; f.setError(ok ? '' : `Enter a whole number from ${lo} to ${hi} for ${what}.`); if (!ok) bad = true; return ok; };
    const body = {
      autoView: view.input.checked, autoLike: like.input.checked,
      likeChance: Number(chance.input.value), maxDelayMinutes: Number(delay.input.value),
      activeStartHour: Number(startSel.select.value), activeEndHour: Number(endSel.select.value),
      ignore: ignore.input.value.split(/[\r\n,]+/).map((x) => x.trim()).filter(Boolean),
    };
    check(chance, body.likeChance, 0, c.likeChanceMax, 'the like chance');
    check(delay, body.maxDelayMinutes, c.longestDelayMinMinutes, c.longestDelayMaxMinutes, 'the longest delay');
    const span = ((body.activeEndHour - body.activeStartHour) + 24) % 24 || 24;
    if (body.activeStartHour === body.activeEndHour || span < 2) { mount(saveMsg, banner('danger', 'Check the active hours', 'The active hours must cover at least 2 hours.')); bad = true; }
    const badNumber = body.ignore.find((n) => !/^\d{7,15}$/.test(n.replace(/[\s\-().+]/g, '')));
    ignore.setError(badNumber ? `"${badNumber.slice(0, 20)}" is not a phone number of 7 to 15 digits with the country code.` : '');
    if (badNumber) bad = true;
    if (bad) return;
    const tzField = tz.input.value.trim();
    if (tzField && (tzField !== saved.timezone || saved.timezoneSet || body.autoView)) body.timezone = tzField;
    if (body.autoView && !tzField) body.timezone = browserTimezone();
    try {
      const d = await api.put(url('/settings'), body);
      fill(d.settings, d.ceilings);
      mount(saveMsg, banner('success', 'Saved', `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`));
      toast('Auto status saved.');
      loadSummary(); loadRecent();
    } catch (e) {
      mount(saveMsg, banner('danger', 'Not saved', errorMessage(e)));
      toast(errorMessage(e), 'error');
    }
  }));

  const form = el('div', { class: 'stack' },
    el('div', { class: 'switch-list' }, view.row, like.row),
    el('div', { class: 'field-row' }, chance.field, delay.field),
    el('div', { class: 'field-row' }, startSel.field, endSel.field),
    tz.field, ignore.field, saveMsg, el('div', { class: 'cluster' }, save));

  root.append(
    card({ title: 'Status today', sub: 'What the feature is doing right now.', body: summaryZone }),
    card({ title: 'Settings', sub: 'Off by default. The limits shown are enforced by the server and cannot be exceeded.', body: form }),
    card({ title: 'Recent automatic actions', sub: 'Newest first.', body: recentZone }));
  mount(summaryZone, skeletonLines(4));
  await Promise.all([loadSummary(), loadRecent()]);
  return { node: root };
}
