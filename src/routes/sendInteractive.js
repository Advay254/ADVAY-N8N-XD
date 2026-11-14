'use strict';

// Interactive messages (v1.6.4): buttons, list and template (buttons with links and a call button).
// Called from src/routes/send.js with the helpers it already uses, so these routes follow exactly the same
// rules as the other /send routes: safety engine pacing and limits, human takeover, queueing, history.
//
//   POST /send/buttons   { to, text, footer?, buttons: [{ id, text }] (1 to 3), mode?, quotedMessageId? }
//   POST /send/list      { to, text, footer?, title?, buttonText, sections: [{ title?, rows: [{ id, title, description? }] }], mode? }
//   POST /send/template  { to, text, footer?, buttons: [{ type: "quickreply"|"url"|"call", text, id?, url?, phone? }], mode? }
//
// mode "native" (default) sends a real WhatsApp button, list or template message.
// mode "text" sends the same choices as a plain text menu ("1. Yes", "2. No") that always shows on every phone;
//   the person answers by typing the number or the words.
//
// WhatsApp decides how native interactive messages look and whether a regular (non business) account may send
// them, and it changes this without notice. A native message can be accepted by the server and still show up as
// plain text or not at all on the other phone. Use mode "text" where it must always work.
//
// The answer to a button or list arrives as a normal message.received event with "reply": { kind, id, title }.

const V = require('../validate');

const MAX_BUTTONS = 3;
const MAX_TEMPLATE_BUTTONS = 5;
const MAX_ROWS = 10;
const MAX_SECTIONS = 10;

const MODES = ['native', 'text'];
const mode = (b) => (b.mode === undefined || b.mode === '' ? 'native' : V.oneOf(b.mode, 'mode', MODES));

const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);

function httpUrl(value, name) {
  const s = V.line(value, name, { max: 2000 }).trim();
  let u;
  try { u = new URL(s); } catch { throw new V.ValidationError(`\`${name}\` must be a full web address starting with https://.`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new V.ValidationError(`\`${name}\` must start with https:// or http://.`);
  return u.toString();
}

function uniqueIds(items, what) {
  const seen = new Set();
  for (const id of items) {
    if (seen.has(id)) throw new V.ValidationError(`Two ${what} use the same id "${id}". Each id must be different.`);
    seen.add(id);
  }
}

// The plain text version of a choice message, used by mode "text".
function menuText(body, lines, footer) {
  return [body, '', ...lines, ...(footer ? ['', footer] : [])].join('\n');
}

module.exports = function mountInteractive(router, d) {
  const { checkConnection, route, dispatch, fingerprint, quoted, optQuotedId, pauseFlag } = d;

  async function go(req, res, { to, ignorePause, qid, content, shown, parts }) {
    await dispatch(req, res, {
      action: 'message', to, ignorePause, fingerprint: fingerprint(...parts), typingChars: shown.length,
      history: { type: 'text', text: shown, quotedId: qid },
      run: (sock) => sock.sendMessage(to, content, quoted(to, qid, req.connId)),
    });
  }

  router.post('/buttons', checkConnection, route('POST /send/buttons', async (req, res) => {
    const b = V.bodyOf(req);
    const to = V.jid(b.to, 'to');
    const ignorePause = pauseFlag(b);
    const text = V.text(b.text, 'text', { max: 4096 });
    const footer = V.line(b.footer, 'footer', { max: 60, required: false }) || '';
    const buttons = V.array(b.buttons, 'buttons', { min: 1, max: MAX_BUTTONS, item: (v, n) => {
      if (!V.isPlainObject(v)) throw new V.ValidationError(`\`${n}\` must be an object with \`id\` and \`text\`.`);
      return { id: V.line(v.id, `${n}.id`, { max: 256 }).trim(), text: clip(V.line(v.text, `${n}.text`, { max: 40 }).trim(), 25) };
    } });
    uniqueIds(buttons.map((x) => x.id), 'buttons');
    const qid = optQuotedId(b);
    const m = mode(b);
    const shown = m === 'text' ? menuText(text, buttons.map((x, i) => `${i + 1}. ${x.text}`), footer) : text;
    const content = m === 'text'
      ? { text: shown }
      : { text, footer, buttons: buttons.map((x) => ({ buttonId: x.id, buttonText: { displayText: x.text }, type: 1 })), headerType: 1 };
    await go(req, res, { to, ignorePause, qid, content, shown, parts: ['buttons', m, text, footer, ...buttons.map((x) => `${x.id}:${x.text}`)] });
  }));

  router.post('/list', checkConnection, route('POST /send/list', async (req, res) => {
    const b = V.bodyOf(req);
    const to = V.jid(b.to, 'to');
    const ignorePause = pauseFlag(b);
    const text = V.text(b.text, 'text', { max: 4096 });
    const footer = V.line(b.footer, 'footer', { max: 60, required: false }) || '';
    const title = V.line(b.title, 'title', { max: 60, required: false }) || '';
    const buttonText = clip(V.line(b.buttonText === undefined || b.buttonText === '' ? 'Choose' : b.buttonText, 'buttonText', { max: 40 }).trim(), 20);
    let total = 0;
    const sections = V.array(b.sections, 'sections', { min: 1, max: MAX_SECTIONS, item: (s, n) => {
      if (!V.isPlainObject(s)) throw new V.ValidationError(`\`${n}\` must be an object with \`rows\`.`);
      const rows = V.array(s.rows, `${n}.rows`, { min: 1, max: MAX_ROWS, item: (r, rn) => {
        if (!V.isPlainObject(r)) throw new V.ValidationError(`\`${rn}\` must be an object with \`id\` and \`title\`.`);
        return {
          id: V.line(r.id, `${rn}.id`, { max: 200 }).trim(),
          title: clip(V.line(r.title, `${rn}.title`, { max: 80 }).trim(), 24),
          description: clip(V.line(r.description, `${rn}.description`, { max: 200, required: false }) || '', 72),
        };
      } });
      total += rows.length;
      return { title: clip(V.line(s.title, `${n}.title`, { max: 60, required: false }) || '', 24), rows };
    } });
    if (total > MAX_ROWS) throw new V.ValidationError(`A list can have at most ${MAX_ROWS} rows in all.`);
    uniqueIds(sections.flatMap((s) => s.rows.map((r) => r.id)), 'rows');
    const qid = optQuotedId(b);
    const m = mode(b);
    let n = 0;
    const lines = [];
    for (const s of sections) {
      if (s.title) lines.push(`*${s.title}*`);
      for (const r of s.rows) { n += 1; lines.push(`${n}. ${r.title}${r.description ? ` - ${r.description}` : ''}`); }
    }
    const shown = m === 'text' ? menuText(text, lines, footer) : text;
    const content = m === 'text'
      ? { text: shown }
      : { text, footer, title, buttonText, sections: sections.map((s) => ({ title: s.title, rows: s.rows.map((r) => ({ title: r.title, rowId: r.id, description: r.description })) })) };
    await go(req, res, { to, ignorePause, qid, content, shown,
      parts: ['list', m, text, footer, title, buttonText, ...sections.flatMap((s) => [s.title, ...s.rows.map((r) => `${r.id}:${r.title}`)])] });
  }));

  router.post('/template', checkConnection, route('POST /send/template', async (req, res) => {
    const b = V.bodyOf(req);
    const to = V.jid(b.to, 'to');
    const ignorePause = pauseFlag(b);
    const text = V.text(b.text, 'text', { max: 4096 });
    const footer = V.line(b.footer, 'footer', { max: 60, required: false }) || '';
    const buttons = V.array(b.buttons, 'buttons', { min: 1, max: MAX_TEMPLATE_BUTTONS, item: (v, n) => {
      if (!V.isPlainObject(v)) throw new V.ValidationError(`\`${n}\` must be an object.`);
      const type = V.oneOf(typeof v.type === 'string' ? v.type.toLowerCase() : v.type, `${n}.type`, ['quickreply', 'url', 'call']);
      const label = clip(V.line(v.text, `${n}.text`, { max: 40 }).trim(), 25);
      if (type === 'quickreply') return { type, text: label, id: V.line(v.id, `${n}.id`, { max: 256 }).trim() };
      if (type === 'url') return { type, text: label, url: httpUrl(v.url, `${n}.url`) };
      return { type, text: label, phone: V.phone(v.phone, `${n}.phone`) };
    } });
    const count = (t) => buttons.filter((x) => x.type === t).length;
    if (count('quickreply') > 3) throw new V.ValidationError('A template can have at most 3 quick reply buttons.');
    if (count('url') > 1) throw new V.ValidationError('A template can have at most 1 link button.');
    if (count('call') > 1) throw new V.ValidationError('A template can have at most 1 call button.');
    uniqueIds(buttons.filter((x) => x.type === 'quickreply').map((x) => x.id), 'buttons');
    const qid = optQuotedId(b);
    const m = mode(b);
    const lines = buttons.map((x, i) => (x.type === 'quickreply' ? `${i + 1}. ${x.text}` : x.type === 'url' ? `${x.text}: ${x.url}` : `${x.text}: +${x.phone}`));
    const shown = m === 'text' ? menuText(text, lines, footer) : text;
    const content = m === 'text'
      ? { text: shown }
      : { text, footer, templateButtons: buttons.map((x, i) => {
        const index = i + 1;
        if (x.type === 'quickreply') return { index, quickReplyButton: { displayText: x.text, id: x.id } };
        if (x.type === 'url') return { index, urlButton: { displayText: x.text, url: x.url } };
        return { index, callButton: { displayText: x.text, phoneNumber: `+${x.phone}` } };
      }) };
    await go(req, res, { to, ignorePause, qid, content, shown,
      parts: ['template', m, text, footer, ...buttons.map((x) => `${x.type}:${x.text}:${x.id || x.url || x.phone}`)] });
  }));
};
