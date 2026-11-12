// Settings: global values stored in the database.

import {
  el, button, card, pageHeader, textField, banner, kvList, withBusy, mount, toast,
  dataTable, errorState, skeletonLines, fmtDateTime, switchRow, confirmDialog,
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

// S3 storage for media (v1.6.0). Optional and off until switched on. The secret is never shown again after saving.
const mb = (bytes) => (bytes >= 1024 * 1024 * 1024 ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function s3Card() {
  const zone = el('div');
  mount(zone, skeletonLines(6));
  async function load() {
    mount(zone, skeletonLines(6));
    try { build(await api.get('/settings/s3')); } catch (e) { mount(zone, errorState(errorMessage(e), load)); }
  }

  function build(d) {
    const c = d.config, lim = d.limits;
    const on = switchRow({ title: 'Store media in S3', help: 'When on, downloaded media goes to your bucket and its link lasts for the number of days below. If S3 is off, full, unreachable or the file is too large, the normal 7 minute link is used, so nothing breaks.', checked: c.enabled });
    const endpoint = textField({ label: 'S3 endpoint URL', type: 'url', value: c.endpoint, placeholder: 'https://s3.example.com', help: 'Leave empty for Amazon S3. For Cloudflare R2, Backblaze B2, DigitalOcean Spaces, MinIO and others, enter the address your provider gives you (host only, no bucket name).' });
    const access = textField({ label: 'Access key ID', value: c.accessKeyId, autocomplete: 'off' });
    const secret = textField({ label: 'Secret access key', type: 'password', value: '', placeholder: c.secretSet ? 'Saved. Leave blank to keep it.' : 'Your secret access key', autocomplete: 'new-password', help: 'Stored encrypted. It is never shown again. Give the key read, write and delete permission on this bucket only.' });
    const bucket = textField({ label: 'Bucket name', value: c.bucket });
    const region = textField({ label: 'Region', value: c.region, help: 'For example us-east-1. Use auto for Cloudflare R2.' });
    const pub = textField({ label: 'Public URL (optional)', type: 'url', value: c.publicUrl, placeholder: 'https://cdn.example.com', help: 'Only if the bucket is public or behind a CDN. Links then point straight at it and never expire until the file is deleted. Leave empty to keep the bucket private: links then go through this gateway and still last for the days below.' });
    const path = switchRow({ title: 'Force path style', help: 'Turn on for MinIO and most S3 compatible providers. Turn off if your provider uses the bucket name in the address.', checked: c.forcePathStyle });
    const maxFile = textField({ label: `Largest file (MB), up to ${lim.maxFileMb}`, type: 'number', inputmode: 'numeric', value: c.maxFileMb, min: 1, max: lim.maxFileMb, help: `Bigger files keep the 7 minute link. The gateway never allows more than ${lim.maxFileMb} MB.` });
    const days = textField({ label: `Keep files for (days), up to ${lim.retentionDays}`, type: 'number', inputmode: 'numeric', value: c.retentionDays, min: 1, max: lim.retentionDays, help: `The gateway deletes each file from the bucket when this time is over. The most allowed is ${lim.retentionDays} days.` });
    const total = textField({ label: `Total space (MB), up to ${lim.maxTotalMb}`, type: 'number', inputmode: 'numeric', value: c.maxTotalMb, min: 1, max: lim.maxTotalMb, help: `When this is reached, new files use the 7 minute link until older ones expire. Keeps you inside the free tier of your provider. The most allowed is ${lim.maxTotalMb} MB.` });
    const out = el('div', { role: 'status', class: 'save-msg' });

    function collect() {
      const body = {
        enabled: on.input.checked, endpoint: endpoint.input.value.trim(), accessKeyId: access.input.value.trim(),
        bucket: bucket.input.value.trim(), region: region.input.value.trim(), publicUrl: pub.input.value.trim(),
        forcePathStyle: path.input.checked,
      };
      if (secret.input.value) body.secretAccessKey = secret.input.value;
      let bad = false;
      for (const [f, key, max] of [[maxFile, 'maxFileMb', lim.maxFileMb], [days, 'retentionDays', lim.retentionDays], [total, 'maxTotalMb', lim.maxTotalMb]]) {
        const v = Number(f.input.value);
        if (!Number.isInteger(v) || v < 1 || v > max) { f.setError(`Enter a whole number from 1 to ${max}.`); bad = true; } else body[key] = v;
      }
      return bad ? null : body;
    }

    const test = button('Test connection', { kind: 'secondary' });
    const save = button('Save', { kind: 'primary' });
    const cancel = button('Cancel', { kind: 'secondary' });
    cancel.addEventListener('click', load);
    test.addEventListener('click', () => withBusy(test, async () => {
      mount(out);
      const body = collect();
      if (!body) return;
      delete body.enabled;
      try { const r = await api.post('/settings/s3/test', body); mount(out, banner('success', 'Connected', r.message)); }
      catch (e) { mount(out, banner('danger', 'Test failed', errorMessage(e))); }
    }));
    save.addEventListener('click', () => withBusy(save, async () => {
      mount(out);
      const body = collect();
      if (!body) return;
      try {
        const r = await api.put('/settings/s3', body);
        build(r);
        const again = zone.querySelector('.save-msg');
        if (again) mount(again, banner('success', 'Saved', r.config.enabled ? 'S3 storage is on.' : 'Saved. S3 storage is off.'));
        toast(r.config.enabled ? 'S3 storage is on.' : 'S3 settings saved.');
      } catch (e) { mount(out, banner('danger', 'Not saved', errorMessage(e))); }
    }));

    const remove = c.configured ? button('Remove saved credentials', { kind: 'ghost', small: true }) : null;
    if (remove) remove.addEventListener('click', async () => {
      const yes = await confirmDialog({ title: 'Remove the S3 credentials?', message: 'The saved access key and secret are deleted from the database. This is refused while files are still stored, because the gateway needs the key to delete them when they expire.', confirmLabel: 'Remove', danger: true });
      if (!yes) return;
      try { build(await api.del('/settings/s3')); toast('S3 credentials removed.'); } catch (e) { mount(out, banner('danger', 'Not removed', errorMessage(e))); }
    });

    mount(zone, el('div', { class: 'stack' },
      banner('info', 'Your bucket, your files', 'Create the bucket with your provider first (Cloudflare R2 and Backblaze B2 have free tiers). Files are stored under the folder advix/. Changing the bucket, endpoint or region is blocked while files are stored.'),
      kvList([['Files stored', String(d.usage.objects)], ['Space used', `${mb(d.usage.bytes)} of ${mb(d.usage.maxBytes)}`]]),
      on.row, endpoint.field, access.field, secret.field, bucket.field, region.field, pub.field, path.row, maxFile.field, days.field, total.field, out,
      el('div', { class: 'cluster' }, cancel, test, save, remove)));
  }
  load();
  return card({ title: 'S3 storage for media', sub: 'Optional. Keeps media in your own bucket so links last days instead of 7 minutes.', body: zone });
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

  const keep = kvList([['Downloaded media is kept for', `${d.fixed.mediaKeepMinutes} minutes, then deleted (unless S3 storage is on)`]]);

  root.append(
    pageHeader({ title: 'Settings', sub: 'Global settings. They apply to every connection and are stored in the database.' }),
    zone,
    card({ title: 'Limits', body: el('div', { class: 'stack' }, fieldNodes, saveErr, el('div', { class: 'cluster' }, save)) }),
    s3Card(),
    retentionCard(),
    card({ title: 'Fixed values', sub: 'These are set by the gateway and cannot be changed here.',
      body: el('div', { class: 'stack' }, keep, el('p', { class: 'help', text: 'Without S3 storage, media links stop working after the same 7 minutes and answer with a file expired and deleted message. Turn on S3 storage above to keep media longer, in your own bucket.' })) }));
  return { node: root, title: 'Settings' };
}
