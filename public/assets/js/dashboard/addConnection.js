// Add connection flow: three steps in a modal.
//   1. Name and webhook URL    2. Keys, shown once    3. Pairing

import { el, button, openModal, stepper, textField, checkRow, keyReveal, banner, withBusy, mount, toast } from '../shared/ui.js';
import { icon } from '../shared/icons.js';
import { api, conn, errorMessage } from './api.js';

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const STEPS = ['Details', 'Keys', 'Link number'];

// Same rules as the server: 2 to 32 characters of lowercase letters, digits,
// hyphen and underscore, starting with a letter or digit.
export function validateName(raw) {
  const name = String(raw || '').trim().toLowerCase();
  if (!name) return 'Enter a name.';
  if (!NAME_PATTERN.test(name)) return 'Use 2 to 32 characters: lowercase letters, numbers, hyphens and underscores, starting with a letter or number.';
  return '';
}
export function validateWebhook(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (v.length > 2048) return 'The address is too long.';
  let u;
  try { u = new URL(v); } catch { return 'Enter a full address such as https://example.com/webhook.'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'The address must start with https:// or http://.';
  if (window.location.protocol === 'https:' && u.protocol !== 'https:') return 'This server runs on https, so the webhook address must start with https://.';
  return '';
}

export function openAddConnection({ meta, onChanged, resumeName }) {
  const body = el('div', { class: 'stack' });
  const footer = el('div', { class: 'modal-foot-slot' });
  let modal = null;
  let created = null;       // { name }
  let polling = null;

  function stop() { if (polling) { clearInterval(polling); polling = null; } }
  function finish() { stop(); modal.close(); onChanged(); }

  // ----- Step 1 -----
  function step1() {
    const name = textField({ label: 'Connection name', placeholder: 'sales', help: 'Lowercase letters, numbers, hyphens and underscores. You cannot rename it later.', maxlength: 64 });
    const url = textField({ label: 'Webhook URL (optional)', type: 'url', inputmode: 'url', placeholder: 'https://example.com/webhook', help: 'Where incoming WhatsApp events are sent. You can set or change it later.' });
    const err = el('div');
    const cancel = button('Cancel', { kind: 'secondary' });
    const next = button('Create connection', { kind: 'primary' });
    cancel.addEventListener('click', () => { stop(); modal.close(); });
    const submit = () => withBusy(next, async () => {
      mount(err);
      const ne = validateName(name.input.value); const ue = validateWebhook(url.input.value);
      name.setError(ne); url.setError(ue);
      if (ne || ue) return;
      try {
        const d = await api.post('/sessions', { name: name.input.value.trim().toLowerCase(), webhookUrl: url.input.value.trim() });
        created = { name: d.connection.name };
        onChanged();
        step2(d);
      } catch (e) {
        mount(err, banner('danger', 'The connection was not created', errorMessage(e)));
      }
    });
    next.addEventListener('click', submit);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); submit(); } });
    mount(body, stepper(STEPS, 0), name.field, url.field, err);
    mount(footer, cancel, next);
    name.input.focus();
  }

  // ----- Step 2 -----
  function step2(d) {
    modal.setDismissible(false);
    const confirm = checkRow({ text: 'I have saved the API key and the signing secret somewhere safe.' });
    const next = button('Continue', { kind: 'primary', disabled: true });
    confirm.input.addEventListener('change', () => { next.disabled = !confirm.input.checked; });
    next.addEventListener('click', () => { modal.setDismissible(true); step3(); });
    mount(body,
      stepper(STEPS, 1),
      banner('warning', 'These are shown only once', 'They cannot be shown again. If you lose them, you will have to rotate them.'),
      keyReveal({ label: 'API key', value: d.apiKey }),
      keyReveal({ label: 'Webhook signing secret', value: d.webhookSecret }),
      confirm.row);
    mount(footer, next);
  }

  // ----- Step 3 -----
  function step3() {
    const phone = textField({ label: 'Phone number', inputmode: 'numeric', placeholder: '254712345678', help: 'Digits only, with the country code and no plus sign. For example 254712345678.', maxlength: 20, autocomplete: 'tel' });
    const slot = el('div', { class: 'stack' });
    const later = button('Finish later', { kind: 'secondary' });
    const getBtn = button('Get pairing code', { kind: 'primary' });
    later.addEventListener('click', finish);

    function success() {
      stop();
      mount(body, stepper(STEPS, 3),
        el('div', { class: 'stack center-stack' }, el('div', { class: 'success-mark' }, icon('check')),
          el('h3', { text: 'Connected' }), el('p', { class: 'muted', text: 'The number is linked. It starts with low sending limits that rise over the first weeks to protect it.' })));
      const open = button('Open connection', { kind: 'primary' });
      open.addEventListener('click', () => { modal.close(); onChanged(); window.location.hash = `#/connections/${encodeURIComponent(created.name)}`; });
      mount(footer, open);
    }

    function showCode(code) {
      const parts = String(code).split('-');
      const shown = parts.length === 2 ? parts : [String(code).slice(0, 4), String(code).slice(4)];
      const copyBtn = button('Copy code', { kind: 'secondary', icon: 'copy' });
      copyBtn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(shown.join('')); toast('Code copied.'); } catch { toast('Copy did not work. Type the code by hand.', 'error'); }
      });
      const retry = button('Get a new code', { kind: 'secondary', icon: 'refresh' });
      retry.addEventListener('click', () => { stop(); mount(slot); getBtn.disabled = false; request(); });
      const waiting = el('p', { class: 'muted', role: 'status', text: 'Waiting for you to enter the code in WhatsApp...' });
      mount(slot,
        el('div', { class: 'pair-code', 'aria-label': `Pairing code ${shown.join(' ')}` }, shown.map((p) => el('span', { text: p }))),
        copyBtn,
        el('ol', { class: 'steps-list' },
          el('li', { text: 'Open WhatsApp on your phone.' }),
          el('li', { text: 'Go to Linked devices.' }),
          el('li', { text: 'Choose Link with a phone number instead.' }),
          el('li', { text: 'Enter the code shown above.' })),
        waiting, retry);
      const started = Date.now();
      stop();
      polling = setInterval(async () => {
        try {
          const s = await api.get(conn(created.name, '/pair/status'));
          if (s.status === 'connected') { success(); return; }
        } catch { /* keep trying; a transient failure is not the end */ }
        if (Date.now() - started > 150000) {
          stop();
          waiting.textContent = 'The code may have expired. Get a new code and try again.';
        }
      }, 3000);
    }

    async function request() {
      const digits = phone.input.value.replace(/[\s\-().+]/g, '');
      if (!/^\d{7,15}$/.test(digits)) { phone.setError('Enter 7 to 15 digits with the country code, no plus sign.'); return; }
      phone.setError('');
      await withBusy(getBtn, async () => {
        try {
          const d = await api.post(conn(created.name, '/pair/code'), { phone: digits });
          showCode(d.code);
        } catch (e) {
          if (e.status === 409 && /already (connected|registered)/i.test(e.message)) { success(); return; }
          const text = e.status === 429 ? 'WhatsApp is rate limiting pairing requests. Wait 60 seconds, then try again.'
            : e.status === 503 ? 'The connection is not ready yet. Wait 5 seconds, then try again.'
            : errorMessage(e);
          mount(slot, banner('danger', 'No pairing code yet', text));
        }
      });
    }
    getBtn.addEventListener('click', request);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === phone.input) { e.preventDefault(); request(); } });

    mount(body, stepper(STEPS, 2), el('p', { text: 'Link the WhatsApp number that this connection will use.' }), phone.field, slot);
    mount(footer, later, getBtn);
    phone.input.focus();
  }

  modal = openModal({ title: resumeName ? `Link ${resumeName}` : 'Add connection', body, footer: [footer], wide: true, onClose: stop });
  // The footer slot holds the buttons; make it lay out like the modal footer.
  footer.className = 'modal-foot-inline';
  if (resumeName) { created = { name: resumeName }; step3(); } else step1();
  return modal;
}
