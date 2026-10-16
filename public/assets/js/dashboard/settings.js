// Settings: global values stored in the database.

import {
  el, button, card, pageHeader, textField, banner, kvList, withBusy, mount, toast,
  dataTable, errorState, skeletonLines, fmtDateTime,
} from '../shared/ui.js';
import { api, errorMessage } from './api.js';

const FIELDS = [
  { key: 'maxConnections', label: 'Maximum connections', help: 'How many WhatsApp numbers this gateway may hold at once. Lowering it does not remove existing connections.' },
  { key: 'maxMediaMb', label: 'Maximum media file size (MB)', help: 'The largest file any connection may accept. A connection can choose a lower size for itself.' },
  { key: 'webhookRetries', label: 'Webhook retry count', help: 'The most times a failed webhook delivery is attempted. Each connection also has a retry window of 5 minutes at most, after which the event is deleted, so fewer attempts may happen.' },
];

const WHERE = { memory: 'Memory', database: 'Database', disk: 'Disk' };

// What is kept and for how long: read-only, from the server's retention registry.
function retentionCard() {
  const zone = el('div', { class: 'stack' });
  async function load() {
    mount(zone, skeletonLines(5));
    try {
      const r = await api.get('/settings/retention');
      const timed = r.items.filter((i) => !i.exception);
      const exceptions = r.items.filter((i) => i.exception);
      mount(zone,
        el('p', { class: 'help', text: r.rule }),
        dataTable([
          { key: 'label', label: 'Item', render: (i) => i.label },
          { key: 'where', label: 'Where', render: (i) => WHERE[i.where] || i.where },
          { key: 'age', label: 'Kept for at most', render: (i) => i.maxAge },
        ], timed),
        el('h3', { class: 'label', text: 'Declared exceptions' }),
        kvList(exceptions.map((i) => [i.label, i.reason])),
        el('p', { class: 'fine-print', text: r.sweep.lastRunAt
          ? `A sweep enforces these every ${r.sweep.everyMinutes} minutes. The last one ran at ${fmtDateTime(r.sweep.lastRunAt)}.`
          : `A sweep enforces these every ${r.sweep.everyMinutes} minutes.` }));
    } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }
  load();
  return card({ title: 'What is kept and for how long', sub: 'Read-only. Every stored item has a maximum age.', body: zone });
}

export async function renderSettings() {
  const d = await api.get('/settings');
  const root = el('div', { class: 'stack-lg' });
  const zone = el('div', { class: 'stack' });

  const n = d.notices;
  if (n.encryptionKeyProblem) zone.append(banner('danger', 'The encryption key does not match this database', 'The ENCRYPTION_KEY in the Render environment is not the one this database was first used with. Restore the original value. Connections cannot start until then.'));
  if (n.database.state !== 'ready') zone.append(banner(n.database.state === 'failing' ? 'danger' : 'info', n.database.state === 'failing' ? 'The database is not available' : 'Connecting to the database', n.database.reason || 'Saving is blocked until the database is ready.'));
  if (n.weakAdminPassword) zone.append(banner('warning', 'The admin password is weak', 'Use at least 12 characters, ideally a long random value. Change ADMIN_PASSWORD in the Render environment.'));

  const inputs = {};
  const fieldNodes = FIELDS.map((f) => {
    const r = d.ranges[f.key];
    const t = textField({ label: f.label, type: 'number', inputmode: 'numeric', value: d.settings[f.key], min: r.min, max: r.max, help: `${f.help} Allowed: ${r.min} to ${r.max}.` });
    inputs[f.key] = t;
    return t.field;
  });
  const saveErr = el('div');
  const save = button('Save settings', { kind: 'primary', disabled: n.database.state !== 'ready' });
  save.addEventListener('click', () => withBusy(save, async () => {
    mount(saveErr);
    const body = {};
    let bad = false;
    for (const f of FIELDS) {
      const r = d.ranges[f.key];
      const v = Number(inputs[f.key].input.value);
      if (!Number.isInteger(v) || v < r.min || v > r.max) { inputs[f.key].setError(`Enter a whole number from ${r.min} to ${r.max}.`); bad = true; }
      else body[f.key] = v;
    }
    if (bad) return;
    try {
      const out = await api.put('/settings', body);
      for (const f of FIELDS) inputs[f.key].input.value = out.settings[f.key];
      toast('Settings saved.');
    } catch (e) { mount(saveErr, banner('danger', 'Not saved', errorMessage(e))); }
  }));

  const keep = kvList([['Downloaded media is kept for', `${d.fixed.mediaKeepMinutes} minutes, then deleted`]]);

  root.append(
    pageHeader({ title: 'Settings', sub: 'Global settings. They apply to every connection and are stored in the database.' }),
    zone,
    card({ title: 'Limits', body: el('div', { class: 'stack' }, fieldNodes, saveErr, el('div', { class: 'cluster' }, save)) }),
    retentionCard(),
    card({ title: 'Fixed values', sub: 'These are set by the gateway and cannot be changed here.',
      body: el('div', { class: 'stack' }, keep, el('p', { class: 'help', text: 'Media links stop working after the same 7 minutes and answer with a file expired and deleted message. Keeping files longer would only fill the server with files that are never used.' })) }));
  return { node: root, title: 'Settings' };
}
