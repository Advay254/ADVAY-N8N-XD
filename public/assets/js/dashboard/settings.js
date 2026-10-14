// Settings: global values stored in the database.

import { el, button, card, pageHeader, textField, banner, kvList, withBusy, mount, toast } from '../shared/ui.js';
import { api, errorMessage } from './api.js';

const FIELDS = [
  { key: 'maxConnections', label: 'Maximum connections', help: 'How many WhatsApp numbers this gateway may hold at once. Lowering it does not remove existing connections.' },
  { key: 'maxMediaMb', label: 'Maximum media file size (MB)', help: 'The largest file any connection may accept. A connection can choose a lower size for itself.' },
  { key: 'webhookRetries', label: 'Webhook retry count', help: 'How many times a failed webhook delivery is attempted, with growing delays, before it is dropped.' },
];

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
    card({ title: 'Fixed values', sub: 'These are set by the gateway and cannot be changed here.',
      body: el('div', { class: 'stack' }, keep, el('p', { class: 'help', text: 'Media links stop working after the same 7 minutes and answer with a file expired and deleted message. Keeping files longer would only fill the server with files that are never used.' })) }));
  return { node: root, title: 'Settings' };
}
