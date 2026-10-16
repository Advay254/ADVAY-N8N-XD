// Safety guide: "How your number stays protected". Every number on this page is
// read from the server, so the page can never disagree with what the safety
// engine actually enforces.

import { el, mount, card, pageHeader, errorState, skeletonLines, banner, dataTable, kvList } from '../shared/ui.js';
import { api, errorMessage } from './api.js';

const sec = (ms) => `${Math.round(ms / 100) / 10}`;
const range = (r) => `${sec(r[0])} to ${sec(r[1])} seconds`;
const pct = (f) => `${Math.round(f * 100)} percent`;

function body(c) {
  const ce = c.ceilings;
  const h = c.health;
  const pace = c.pacingMilliseconds;
  const days = (w) => (w.toDay === null ? `Day ${w.fromDay} onwards` : `Days ${w.fromDay} to ${w.toDay}`);

  return el('div', { class: 'stack-lg' },
    banner('warning', 'No tool can remove the risk of a ban', 'These protections lower the chance of a restriction. They cannot make a number unbannable, because WhatsApp decides. Use a number you can afford to lose.'),

    card({ title: 'Warm-up: new numbers start small', sub: 'A freshly linked number gets low limits that rise with its age.', body: el('div', { class: 'stack' },
      el('p', { text: 'WhatsApp watches new numbers closely. A number that sends hundreds of messages on its first day looks like spam, so the gateway holds a new number to a small daily allowance and raises it day by day.' }),
      dataTable([
        { key: 'days', label: 'Age of the link', render: days },
        { key: 'm', label: 'Messages per day', render: (w) => w.messagesPerDay },
        { key: 'f', label: 'Cold outreach per day', render: (w) => w.coldOutreachPerDay || w.firstContactPerDay },
      ], c.warmupSchedule),
      el('p', { class: 'fine-print', text: c.earlierAgesScale })) }),

    card({ title: 'Cold outreach: the riskiest thing a number does', body: el('div', { class: 'stack' },
      el('p', { text: 'Cold outreach is a message that starts a conversation with a number that is not a saved contact, has no chat on the phone and has not messaged this connection. It is the most common reason for reports and restrictions, so it has its own, lower limit and the slowest pace. Replying to someone who wrote first is never cold outreach, however new their number is, and is faster.' }),
      el('p', { text: 'No reply, no second cold message: after a cold message to a number, further messages to it are refused until that number replies. The record is kept for 25 hours, then the number counts as cold again and uses the daily cap. Numbers seen only through a shared group get a tighter cap: half of the daily cold outreach cap, rounded up, never below 2.' }),
      kvList([
        ['Cold outreach per day, at full age', String(ce.coldOutreachPerDay || ce.firstContactPerDay)],
        ['Same message to many cold numbers', `Stopped after ${c.bulkRule.distinctNewRecipients} different cold numbers within ${c.bulkRule.windowMinutes} minutes`],
        ['Exact same message to the same person', `Refused for ${c.duplicateWindowSeconds} seconds`],
        ['Number checks', `${ce.numberChecksPerHour} per hour, and results are remembered for up to ${c.numberExistsCacheHours || 25} hours`],
      ])) }),

    card({ title: 'Human-like timing', sub: 'Messages are spaced and preceded by a typing indicator, never sent in a burst.', body: el('div', { class: 'stack' },
      dataTable([
        { key: 's', label: 'Situation', render: (r) => r[0] },
        { key: 'g', label: 'Wait between messages', render: (r) => r[1] },
      ], [
        ['Replying to someone who wrote in the last day', range(pace.reply)],
        ['Someone who has written before', range(pace.knownContact)],
        ['A person who never wrote to this number', range(pace.firstContact)],
        ['Reactions and status views', range(pace.light)],
        ['Group changes', range(pace.group)],
        ['Status posts', range(pace.statusPost)],
        ['Lookups and number checks', range(pace.lookup)],
      ]),
      el('p', { text: `The typing indicator lasts in proportion to the message length, between ${sec(c.typing.minMs)} and ${sec(c.typing.maxMs)} seconds. At most ${ce.messagesPerMinute} messages per minute and about ${ce.messagesPerHour} per hour at full age.` }),
      el('p', { text: `When a send cannot go out right now, the request waits up to ${c.requestWaitSeconds} seconds and then answers that it is queued. Queued items that wait longer than ${c.queueItemTtlMinutes} minutes are dropped.` })) }),

    card({ title: 'Limits at full age', sub: 'Reached after the warm-up above.', body: kvList([
      ['Messages per day', String(ce.messagesPerDay)],
      ['Reactions per day', String(ce.reactionsPerDay)],
      ['Lookups per day (pictures, About, group lists)', String(ce.lookupsPerDay)],
      ['Status posts per day', String(ce.statusPostsPerDay)],
      ['Status views per day', String(ce.statusViewsPerDay)],
      ['Status likes, reactions and replies per day', String(ce.statusInteractionsPerDay)],
      ['Groups created per day', String(ce.groupsCreatedPerDay)],
      ['People added to groups per day', String(ce.participantsAddedPerDay)],
      ['People removed from groups per day', String(ce.participantsRemovedPerDay)],
      ['Waiting in the queue', String(ce.queueLength)],
    ]) }),

    card({ title: 'Protected pauses', body: el('div', { class: 'stack' },
      el('p', { text: 'The gateway watches how sends turn out. When they start failing, it first slows down, and if things get worse it stops all sending on that number for a while. Reading and viewing data keep working during a pause.' }),
      kvList([
        ['Slows down', `${pct(h.failureRateCaution)} of recent sends failing (after ${h.minSamples} sends), ${h.consecutiveCaution} rejected in a row, or ${h.disconnectsCaution} disconnects in ${h.disconnectWindowMs / 60000} minutes`],
        ['Pauses', `${pct(h.failureRatePause)} failing, ${h.consecutivePause} rejected in a row, or ${h.disconnectsPause} disconnects in ${h.disconnectWindowMs / 60000} minutes`],
        ['Length of a pause', `${h.pauseHoursFailures} hours after failures or disconnects, ${h.pauseHoursForbidden} hours if WhatsApp forbids the connection`],
        ['While slowed down', `Waits are multiplied by ${h.slowFactorCaution}, up to ${h.slowFactorMax}`],
      ])) }),

    card({ title: 'Why the limits cannot be raised', body: el('div', { class: 'prose' },
      el('p', { text: 'These numbers are fixed in the program. No setting, environment variable or dashboard control can raise them. A connection can only lower its own limits, with its limit scale setting. This is on purpose: a limit that can be raised in a hurry is a limit that gets raised on the day it matters most.' }),
      el('p', { class: 'fine-print', text: c.note })) }),

    card({ title: 'What you should do', body: el('ul', { class: 'prose' },
      el('li', { text: 'Use a number you can afford to lose. Do not link the number your business depends on.' }),
      el('li', { text: 'Do not message people who do not expect it. Reports from recipients are the fastest way to a restriction.' }),
      el('li', { text: 'Reply rather than cold message. Answering someone who wrote first is the safest use of a number.' }),
      el('li', { text: 'Let a new number warm up. Do not try to work around the daily allowance.' }),
      el('li', { text: 'Keep the phone online and the number in normal use, with real chats.' }),
      el('li', { text: 'If the health rating drops to caution or serious, stop and let it recover.' }),
      el('li', { text: 'No tool removes the risk. These steps only make a restriction less likely.' })) }),
  );
}

export async function renderSafetyGuide() {
  const head = pageHeader({ title: 'Safety guide', sub: 'How your number stays protected.' });
  const zone = el('div');
  async function load() {
    mount(zone, skeletonLines(8));
    try {
      const c = await api.get('/settings/safety-limits');
      mount(zone, body(c));
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }
  load();
  return { node: el('div', null, head, zone), title: 'Safety guide' };
}
