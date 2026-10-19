// Overview tab: status, number, warm-up stage and the safety panel.

import { el, card, statTile, kvList, banner, healthChip, usageBar, progressBar, fmtDateTime, fmtUntil, emptyState } from '../shared/ui.js';

const USAGE_ROWS = [
  ['messagesPerDay', 'Messages per day'],
  ['messagesPerHour', 'Messages per hour'],
  ['messagesPerMinute', 'Messages per minute'],
  ['firstContactPerDay', 'Cold outreach per day'],
  ['groupColdOutreachPerDay', 'Cold outreach to group-only numbers per day'],
  ['numberChecksPerHour', 'Number checks per hour'],
  ['lookupsPerDay', 'Lookups per day'],
  ['reactionsPerDay', 'Reactions per day'],
  ['statusPostsPerDay', 'Status posts per day'],
  ['statusViewsPerDay', 'Status views per day'],
  ['statusInteractionsPerDay', 'Status likes and replies per day'],
  ['groupsCreatedPerDay', 'Groups created per day'],
  ['participantsAddedPerDay', 'Group members added per day'],
  ['participantsRemovedPerDay', 'Group members removed per day'],
];

export async function renderOverview(ctx) {
  const { row, safety } = ctx;
  const root = el('div', { class: 'stack-lg' });
  const phone = row.phoneNumber ? `+${row.phoneNumber}` : 'Not linked';

  root.append(el('div', { class: 'grid grid-stats' },
    statTile('Status', ({ connected: 'Connected', connecting: 'Connecting', standby: 'Standby', disconnected: 'Disconnected', logged_out: 'Logged out' })[row.status] || row.status),
    statTile('Phone number', phone),
    statTile('Linked since', row.linkedAt ? fmtDateTime(row.linkedAt) : 'Not linked')));

  // Retry requests: a recipient's phone that could not read a message asks for it again. Requests that
  // cannot be answered are the ones that leave "Waiting for this message" on the phone.
  if (safety && safety.retries) {
    const r = safety.retries;
    root.append(el('div', { class: 'grid grid-stats' },
      statTile('Retries received', String(r.retriesReceived), `Last ${r.windowHours} hours`),
      statTile('Retries not answered', String(r.retriesUnanswered), r.retriesUnanswered ? 'The message was no longer stored' : 'Last ' + r.windowHours + ' hours')));
  }

  if (row.linkState !== 'linked') {
    root.append(banner('info', 'This number is not linked', 'Use Link number at the top of the page to pair it with a WhatsApp account.'));
  }

  if (!safety) {
    root.append(card({ title: 'Safety', body: emptyState({ iconName: 'shield', title: 'Safety data is not available', text: 'It could not be loaded right now. Reload the page to try again.' }) }));
    return { node: root };
  }

  const w = safety.warmup;
  const frac = w.atCeiling || w.establishedWithoutTimestamp ? 1 : Math.min(1, (w.ageDays || 0) / 21);
  const warmBody = el('div', { class: 'stack' },
    progressBar(frac, 'Warm-up progress'),
    kvList([
      ['Stage', w.establishedWithoutTimestamp ? 'Established number' : w.stage],
      ['Age', w.linkedAt ? `${w.ageDays} day${w.ageDays === 1 ? '' : 's'}` : 'Not available'],
      ['Next rise', w.nextRise ? `${fmtDateTime(w.nextRise.at)} (up to ${w.nextRise.limits.messagesPerDay} messages per day)` : 'At the ceiling'],
    ]),
    el('p', { class: 'help', text: 'A newly linked number starts with low limits that rise over the first weeks. This is how the gateway reduces the risk of a ban.' }));
  root.append(card({ title: 'Warm-up', sub: 'Limits grow as the number ages.', body: warmBody }));

  const h = safety.health;
  const panelBody = el('div', { class: 'stack' });
  if (h.pausedUntil) {
    panelBody.append(banner('danger', 'Sending is paused to protect this number', `${h.pauseReason || 'A warning sign was detected.'} Sending resumes in ${fmtUntil(h.pausedUntil)} (${fmtDateTime(h.pausedUntil)}).`));
  }
  panelBody.append(
    el('div', { class: 'cluster' }, healthChip(h.rating), el('span', { class: 'muted', text: h.summary })),
    el('div', { class: 'grid grid-2' }, USAGE_ROWS.map(([key, label]) => {
      const u = safety.usage[key];
      return u ? usageBar({ name: label, used: u.used, limit: u.limit, queued: u.queued }) : null;
    })),
    el('p', { class: 'help', text: `Queue: ${safety.queue.length} of ${safety.queue.max} places used.` }),
    banner('info', null, 'These limits are fixed to protect the number. They can only be lowered, never raised.'));
  root.append(card({ title: 'Safety', sub: 'Today\'s usage against the limits.', body: panelBody }));
  return { node: root };
}
