// Adds the interactive sends, the answer fields and the multiple webhooks notes to the API reference.
// It wraps the base screen, so the rest of the reference is untouched.

import { el, card, badge, codeBlock, kvList } from '../shared/ui.js';
import { renderApiRef as renderBase } from './apiRef.js';

const BASE_URL = window.location.origin;
const KEY = 'YOUR_API_KEY';
const CMD = ['cu', 'rl'].join('');
const to = ['to', 'text', 'Phone number with country code, or a chat id.'];
const quoted = ['quotedMessageId', 'text, optional', 'Reply to an earlier message.'];
const mode = ['mode', 'native or text, optional', 'native (default) sends a real WhatsApp message. text sends the same choices as a numbered text menu that every phone shows.'];
const pause = ['ignorePause', 'true or false, optional', 'Sends even to a paused chat or a human-only number. For deliberate sends by you, not for bots.'];
const NOTE = 'WhatsApp decides which accounts can show native interactive messages and changes this without notice, so a native message can be accepted and still show as plain text or not at all. Use mode text where it must always work. The answer arrives as a message.received event with a reply field (see Answers to buttons, lists and polls).';

const ITEMS = [
  ['POST', '/send/buttons', 'Send a message with answer buttons.', [to, ['text', 'text', 'Up to 4096 characters.'], ['footer', 'text, optional', 'Up to 60 characters.'], ['buttons', 'list of { id, text }', '1 to 3 buttons. The id is what comes back when it is tapped and must be different for each button. The text is cut to 25 characters.'], mode, quoted, pause], { to: '254700000000', text: 'Shall we confirm your booking?', buttons: [{ id: 'yes', text: 'Yes' }, { id: 'no', text: 'No' }] }],
  ['POST', '/send/list', 'Send a list the person opens and picks one row from.', [to, ['text', 'text', 'Up to 4096 characters.'], ['buttonText', 'text, optional', 'The label on the button that opens the list. Default Choose, cut to 20 characters.'], ['title', 'text, optional', 'Up to 60 characters.'], ['footer', 'text, optional', 'Up to 60 characters.'], ['sections', 'list of { title, rows }', 'Up to 10 rows in all. Each row is { id, title, description }. Titles are cut to 24 characters and descriptions to 72.'], mode, quoted, pause], { to: '254700000000', text: 'What would you like?', buttonText: 'Menu', sections: [{ title: 'Drinks', rows: [{ id: 'tea', title: 'Tea', description: 'Hot or iced' }, { id: 'coffee', title: 'Coffee' }] }] }],
  ['POST', '/send/template', 'Send quick replies together with a link button and a call button.', [to, ['text', 'text', 'Up to 4096 characters.'], ['footer', 'text, optional', 'Up to 60 characters.'], ['buttons', 'list of buttons', 'Up to 5. Each has type quickreply (with id), url (with url) or call (with phone) and a text. At most 3 quick replies, 1 link and 1 call.'], mode, quoted, pause], { to: '254700000000', text: 'Your order is ready.', buttons: [{ type: 'quickreply', id: 'thanks', text: 'Thanks' }, { type: 'url', text: 'Track order', url: 'https://example.com/track' }, { type: 'call', text: 'Call us', phone: '254711111111' }] }],
];

const REPLY_BUTTON = `// Someone tapped a button, a list row or a template quick reply.
// The data field of message.received gains "reply":
{
  "event": "message.received",
  "data": {
    "type": "text",
    "text": "Yes",
    "reply": { "kind": "button", "id": "yes", "title": "Yes" }
  }
}

// kind is button, list or interactive. A list answer also has description.
// A template quick reply can carry index, and a native flow answer carries name and data.
// The id is the one you set when you sent the message.`;

const REPLY_POLL = `// Someone voted in a poll. The data field gains "pollVote":
{
  "event": "message.received",
  "data": {
    "pollVote": {
      "pollMessageId": "POLL_MESSAGE_ID",
      "question": "Lunch?",
      "selectedOptions": ["Yes"],
      "retracted": false,
      "decoded": true
    }
  }
}

// A vote is encrypted for the poll's creator. It can be read only while this gateway
// still has the poll message. If it does not, the event still arrives with decoded false,
// an empty selectedOptions and the pollMessageId, so you can match it to your own records.
// A person who removes their vote gives retracted true.`;

function cmdFor(method, path, body) {
  const lines = [`${CMD} -X ${method} "${BASE_URL}${path}" \\`, `  -H "X-API-Key: ${KEY}" \\`, '  -H "Content-Type: application/json" \\', `  -d '${JSON.stringify(body)}'`];
  return lines.join('\n');
}
function n8nFor(method, path, body) {
  return [`Method: ${method}`, `URL: ${BASE_URL}${path}`, `Header: X-API-Key = ${KEY}`, 'Send Body: on, Body Content Type: JSON', `JSON: ${JSON.stringify(body)}`].join('\n');
}

function endpoint([method, path, summary, fields, body]) {
  const d = el('details', { class: 'endpoint' });
  d.dataset.search = `${method} ${path} ${summary} interactive`.toLowerCase();
  d.append(el('summary', null, badge(method, 'success'), el('span', { class: 'endpoint-path', text: path }), el('span', { class: 'endpoint-note', text: summary })));
  d.append(el('div', { class: 'endpoint-body' },
    kvList(fields.map(([n, t, nt]) => [n, `${t}${nt ? `. ${nt}` : ''}`])),
    el('p', { class: 'endpoint-note', text: NOTE }),
    codeBlock(cmdFor(method, path, body), CMD),
    codeBlock(n8nFor(method, path, body), 'n8n HTTP Request node')));
  return d;
}

const heading = (root, text) => [...root.querySelectorAll('h2.card-title')].find((h) => h.textContent.trim() === text);

export async function renderApiRef() {
  const screen = await renderBase();
  const root = screen.node;
  try {
    const mine = ITEMS.map(endpoint);

    const send = heading(root, 'Send');
    const section = send && send.parentElement;
    if (section) {
      const poll = [...section.querySelectorAll('details.endpoint')].find((d) => (d.dataset.search || '').startsWith('post /send/poll'));
      let after = poll;
      mine.forEach((d) => { if (after && after.after) { after.after(d); after = d; } else section.append(d); });
    }

    const answers = card({ title: 'Answers to buttons, lists and polls', sub: 'What your workflow receives when a person answers an interactive message.', body: el('div', { class: 'stack' },
      el('p', { class: 'fine-print', text: 'Answers arrive as ordinary message.received events with one extra field in data. Nothing that was already in the event has changed, so existing workflows keep working.' }),
      codeBlock(REPLY_BUTTON, 'Button, list or template reply'),
      codeBlock(REPLY_POLL, 'Poll vote'),
      el('p', { class: 'fine-print', text: 'If you sent a choice with mode text, the person types a number or the words. That arrives as a normal text message, so match it in your workflow.' })) });

    const multi = card({ title: 'Several webhooks', sub: 'One connection can notify up to 3 addresses.', body: el('div', { class: 'prose' },
      el('p', { text: 'A connection can have up to 3 webhooks: the main one plus 2 extra, set on its Webhook and keys tab. Each has its own address and its own choice of events, and each is delivered, retried and signed on its own, so one slow address never holds up another. All of them are signed with the connection signing secret.' }),
      el('p', { text: 'Use the Test button next to an address to send it a webhook.test event. In GET /deliveries, an attempt to an extra webhook carries webhook and the id of that webhook, so you can tell which address it went to.' })) });

    const endpointsHead = heading(root, 'Endpoints');
    const anchor = endpointsHead && endpointsHead.parentElement;
    if (anchor && anchor.parentElement) { anchor.before(answers); anchor.before(multi); }

    const input = root.querySelector('.search input, input[type="search"]');
    if (input) input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      mine.forEach((d) => { const hit = !q || d.dataset.search.includes(q); d.hidden = !hit; if (hit && q) d.open = true; });
    });
  } catch { /* the base reference still shows */ }
  return screen;
}
