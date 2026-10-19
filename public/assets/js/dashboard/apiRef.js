// API reference, written for the connection model: every connection has its own
// API key, and every call acts on that one connection. The page needs no
// connection of its own.

import {
  el, mount, card, pageHeader, emptyState, searchBox, badge, codeBlock, banner, kvList, errorState,
} from '../shared/ui.js';
import { api } from './api.js';

const BASE_URL = window.location.origin;
const KEY = 'YOUR_API_KEY';
const to = ['to', 'text', 'Phone number with country code, or a chat id.'];
const quoted = ['quotedMessageId', 'text, optional', 'Reply to an earlier message.'];
const media = [['file', 'file', 'Upload the file (multipart form), or'], ['url', 'text', 'an address the server downloads.']];

// method, path, summary, fields [[name, type, note]], body (example JSON or null), note
const GROUPS = [
  { id: 'send', title: 'Send', items: [
    ['POST', '/send/text', 'Send a text message.', [to, ['text', 'text', 'Up to 20000 characters.'], quoted], { to: '254700000000', text: 'Hello' }],
    ['POST', '/send/image', 'Send an image.', [to, ...media, ['caption', 'text, optional', ''], ['viewOnce', 'true or false, optional', '']], { to: '254700000000', url: 'https://example.com/photo.jpg', caption: 'Photo' }],
    ['POST', '/send/video', 'Send a video.', [to, ...media, ['caption', 'text, optional', ''], ['viewOnce', 'true or false, optional', '']], { to: '254700000000', url: 'https://example.com/clip.mp4' }],
    ['POST', '/send/audio', 'Send audio or a voice note.', [to, ...media, ['ptt', 'true or false, optional', 'true sends a voice note. The file must be Ogg Opus (.ogg); other formats are refused. The gateway does not convert audio.']], { to: '254700000000', url: 'https://example.com/voice.ogg', ptt: true }],
    ['POST', '/send/document', 'Send a document.', [to, ...media, ['filename', 'text, optional', ''], ['mimetype', 'text, optional', ''], ['caption', 'text, optional', '']], { to: '254700000000', url: 'https://example.com/file.pdf', filename: 'file.pdf' }],
    ['POST', '/send/reaction', 'React to a message. An empty emoji removes the reaction.', [to, ['messageId', 'text', ''], ['emoji', 'text', 'Any single reaction.']], { to: '254700000000', messageId: 'MESSAGE_ID', emoji: 'REACTION' }],
    ['POST', '/send/location', 'Send a location.', [to, ['latitude', 'number', ''], ['longitude', 'number', ''], ['name', 'text, optional', ''], ['address', 'text, optional', '']], { to: '254700000000', latitude: -0.4, longitude: 37.65, name: 'Meeting point' }],
    ['POST', '/send/contact', 'Send a contact card.', [to, ['contactName', 'text', ''], ['contactPhone', 'text', 'Digits with country code.']], { to: '254700000000', contactName: 'Amy', contactPhone: '254711111111' }],
    ['POST', '/send/poll', 'Send a poll.', [to, ['question', 'text', ''], ['options', 'list of text', '2 to 12 options.'], ['multiSelect', 'true or false, optional', '']], { to: '254700000000', question: 'Lunch?', options: ['Yes', 'No'] }],
    ['POST', '/send/typing', 'Show "typing" for a moment. Not counted as a message.', [to, ['duration', 'milliseconds, optional', '100 to 10000.']], { to: '254700000000', duration: 3000 }],
    ['POST', '/send/read', 'Mark a message as read.', [['chatId', 'text', ''], ['messageId', 'text', ''], ['participant', 'text, optional', 'Needed for groups.']], { chatId: '254700000000', messageId: 'MESSAGE_ID' }],
  ] },
  { id: 'chats', title: 'Chats', items: [
    ['GET', '/chats', 'Raw list of chats seen since the connection started.', [['limit', 'number, optional', 'Up to 200.'], ['offset', 'number, optional', '']], null],
    ['GET', '/chats/overview', 'Chat list with names, previews and flags.', [['filter', 'all, direct, groups or archived', ''], ['search', 'text, optional', ''], ['limit', 'number, optional', ''], ['offset', 'number, optional', '']], null],
    ['GET', '/chats/CHAT_ID', 'One chat.', [], null],
    ['GET', '/chats/CHAT_ID/messages', 'Raw recent messages of a chat.', [['limit', 'number, optional', 'Up to 100.']], null],
    ['GET', '/chats/CHAT_ID/conversation', 'The conversation as plain messages with reactions folded in.', [['limit', 'number, optional', 'Up to 50.']], null, 'Only messages seen since the connection started are available.'],
    ['POST', '/chats/CHAT_ID/messages/MESSAGE_ID/media', 'Download a received file and get a signed link.', [], null, 'The link works for a few minutes. Files are deleted 7 minutes after they are downloaded; after that the link answers 410.'],
    ['POST', '/chats/CHAT_ID/read', 'Mark a message as read.', [['messageId', 'text', ''], ['participant', 'text, optional', '']], { messageId: 'MESSAGE_ID' }],
    ['PUT', '/chats/CHAT_ID/archive', 'Archive or unarchive.', [['archive', 'true or false', '']], { archive: true }],
    ['PUT', '/chats/CHAT_ID/mute', 'Mute or unmute.', [['mute', 'true or false', ''], ['muteEndTime', 'time in milliseconds, optional', 'Up to one year ahead. Default 8 hours.']], { mute: true }],
    ['PUT', '/chats/CHAT_ID/pin', 'Pin or unpin.', [['pin', 'true or false', '']], { pin: true }],
    ['DELETE', '/chats/CHAT_ID', 'Delete a chat from the phone.', [], null],
  ] },
  { id: 'contacts', title: 'Contacts', items: [
    ['GET', '/contacts', 'Contacts known to the connection.', [['search', 'text, optional', ''], ['limit', 'number, optional', 'Up to 500.'], ['offset', 'number, optional', '']], null],
    ['GET', '/contacts/blocklist', 'Blocked contacts.', [], null, 'Counts as a lookup.'],
    ['GET', '/contacts/CONTACT/profilepic', 'Profile picture address.', [], null, 'Counts as a lookup.'],
    ['GET', '/contacts/CONTACT/status', 'The About text.', [], null, 'Counts as a lookup.'],
    ['GET', '/contacts/CONTACT/exists', 'Whether a number is on WhatsApp.', [], null, 'Counted per hour. Checking many numbers quickly is a common reason for restrictions.'],
    ['POST', '/contacts/CONTACT/block', 'Block or unblock.', [['block', 'true or false', '']], { block: true }],
  ] },
  { id: 'groups', title: 'Groups', items: [
    ['GET', '/groups', 'Groups of the connection, from a saved list.', [['refresh', '1, optional', 'Forces a refresh. Counts as a lookup.']], null],
    ['POST', '/groups', 'Create a group.', [['subject', 'text', 'Up to 100 characters.'], ['participants', 'list of text', 'Numbers with country code.']], { subject: 'Team', participants: ['254700000001'] }, 'Limited per day.'],
    ['GET', '/groups/GROUP_ID', 'Group details and members.', [], null, 'Counts as a lookup.'],
    ['PUT', '/groups/GROUP_ID/subject', 'Rename a group.', [['subject', 'text', '']], { subject: 'New name' }],
    ['PUT', '/groups/GROUP_ID/description', 'Change the description.', [['description', 'text', '']], { description: 'About this group' }],
    ['POST', '/groups/GROUP_ID/participants', 'Add, remove, promote or demote members.', [['participants', 'list of text', ''], ['action', 'add, remove, promote or demote', '']], { participants: ['254700000001'], action: 'add' }, 'Adding and removing are limited per day, each person counts.'],
    ['GET', '/groups/GROUP_ID/invite', 'Get the invite link.', [], null],
    ['DELETE', '/groups/GROUP_ID/invite', 'Revoke the invite link.', [], null],
    ['PUT', '/groups/GROUP_ID/settings', 'Who can send or edit.', [['setting', 'announcement, not_announcement, locked or unlocked', '']], { setting: 'announcement' }],
    ['DELETE', '/groups/GROUP_ID/leave', 'Leave the group.', [], null],
  ] },
  { id: 'status', title: 'Status', items: [
    ['GET', '/status/received', 'Statuses received since the connection started.', [['limit', 'number, optional', 'Up to 200.']], null],
    ['POST', '/status/received/MESSAGE_ID/media', 'Download a received status file and get a signed link.', [], null, 'The link works for a few minutes.'],
    ['POST', '/status/text', 'Post a text status.', [['text', 'text', 'Up to 700 characters.'], ['backgroundColor', 'hex colour, optional', 'For example #0B6B54.'], ['font', 'number, optional', '0 to 10.']], { text: 'Hello', backgroundColor: '#0B6B54' }, 'Limited per day.'],
    ['POST', '/status/image', 'Post an image status.', [...media, ['caption', 'text, optional', '']], { url: 'https://example.com/photo.jpg', caption: 'Hi' }, 'Limited per day.'],
    ['POST', '/status/video', 'Post a video status.', [...media, ['caption', 'text, optional', '']], { url: 'https://example.com/clip.mp4' }, 'Limited per day.'],
    ['POST', '/status/view', 'View a status.', [['messageId', 'text', ''], ['participant', 'text', 'Who posted it.']], { messageId: 'MESSAGE_ID', participant: '254700000000' }],
    ['POST', '/status/like', 'Like a status with a heart.', [['messageId', 'text', ''], ['statusOwnerJid', 'text', 'Who posted it.']], { messageId: 'MESSAGE_ID', statusOwnerJid: '254700000000' }],
    ['POST', '/status/react', 'React to a status with a reaction you supply.', [['messageId', 'text', ''], ['statusOwnerJid', 'text', ''], ['emoji', 'text', '']], { messageId: 'MESSAGE_ID', statusOwnerJid: '254700000000', emoji: 'REACTION' }],
    ['POST', '/status/reply', 'Reply to a status.', [['messageId', 'text', ''], ['statusOwnerJid', 'text', ''], ['text', 'text', '']], { messageId: 'MESSAGE_ID', statusOwnerJid: '254700000000', text: 'Nice' }],
    ['GET', '/status/privacy', 'Whether read receipts are on.', [], null],
    ['POST', '/status/privacy/read-receipts', 'Turn read receipts on or off.', [['enabled', 'true or false', 'One setting for chats and statuses.']], { enabled: true }],
  ] },
  { id: 'connection', title: 'Connection and safety', items: [
    ['GET', '/session', 'State of this connection.', [], null],
    ['POST', '/session/reconnect', 'Reconnect a connection that stopped.', [], null],
    ['POST', '/session/logout', 'Unlink the number.', [], null],
    ['GET', '/safety', 'Today\'s usage against the limits, warm-up stage and health.', [], null],
    ['GET', '/safety/limits', 'The real limits that are built in.', [], null],
    ['GET', '/safety/classify/NUMBER', 'How the engine sees a number: cold_outreach, reply or known.', [], null, 'Cold outreach means a number that is not a saved contact, has no chat on the phone and has not messaged this connection.'],
    ['GET', '/safety/queue/QUEUE_ID', 'State of a queued action.', [], null],
    ['GET', '/deliveries', 'The last 50 webhook delivery attempts, newest first.', [['limit', 'number, optional', 'Up to 50.']], null, 'Memory only, kept at most 25 hours. Shows event type, outcome, status and attempt number, never message content.'],
    ['GET', '/activity', 'Recent events, newest first.', [['limit', 'number, optional', 'Up to 300.']], null],
    ['GET', '/autostatus/settings', 'Auto status settings.', [], null],
    ['PUT', '/autostatus/settings', 'Change auto status settings.', [['autoView', 'true or false', 'More fields are listed by GET /autostatus/settings.']], { autoView: true }],
    ['GET', '/autostatus/summary', 'What auto status did today and what is next.', [], null],
    ['GET', '/autostatus/recent', 'Recent automatic actions.', [['limit', 'number, optional', '']], null],
    ['GET', '/batching/settings', 'Message batching settings and the hard limits.', [], null, 'Off by default. When on, text messages from one person in a private chat are held briefly and delivered as one message.received event that carries a batch object.'],
    ['PUT', '/batching/settings', 'Change message batching settings.', [['enabled', 'true or false', ''], ['quietSeconds', 'number, optional', '2 to 15. Wait after the latest message.'], ['maxHoldSeconds', 'number, optional', '5 to 30. Longest wait from the first message. Not lower than quietSeconds.']], { enabled: true, quietSeconds: 4, maxHoldSeconds: 12 }],
    ['GET', '/takeover/settings', 'Human takeover settings, the human-only list and the hard limits.', [], null, 'Off by default. When on, a chat goes quiet for the bot while you answer it yourself from your phone. Sends to a paused chat are refused with 409 (rule chat_paused); sends to a human-only number are refused with 409 (rule human_only).'],
    ['PUT', '/takeover/settings', 'Change human takeover settings.', [['enabled', 'true or false', ''], ['pauseMinutes', 'number, optional', '5 to 1440.'], ['humanOnly', 'list of numbers, optional', 'Up to 200 numbers with country code. Replaces the list. Works even when enabled is false.']], { enabled: true, pauseMinutes: 120, humanOnly: ['254700000001'] }],
    ['GET', '/takeover/paused', 'Chats that are paused now, with their end times.', [], null],
    ['POST', '/takeover/pause', 'Pause one private chat by hand.', [['chatId', 'text', 'A number or a person ID. Not a group.'], ['minutes', 'number, optional', '5 to 1440. Default is the configured pause length.']], { chatId: '254700000000', minutes: 60 }, 'Refused with 409 while human takeover is off.'],
    ['POST', '/takeover/resume', 'Resume one paused chat.', [['chatId', 'text', '']], { chatId: '254700000000' }],
    ['GET', '/history?chat=254700000000&limit=12', 'Read the last messages of one personal chat, oldest first.', [['chat', 'text', 'A phone number with country code, or a personal WhatsApp id. Groups and the connection\'s own number answer 400.'], ['limit', 'number, optional', '1 to 12. Default 12.']], null, 'Off by default. Not found, switched off and human-only chats answer 200 with found false and a plain note. Reading does not count against the safety limits.'],
    ['DELETE', '/history?chat=254700000000', 'Delete the stored history of one chat. Without chat, deletes all stored history of the connection.', [['chat', 'text, optional', 'Leave it out to delete everything stored for this connection.']], null],
    ['GET', '/history/settings', 'Chat history switch, hard limits and how much is stored now.', [], null],
    ['PUT', '/history/settings', 'Switch chat history on or off.', [['enabled', 'true or false', 'Switching off deletes the stored history at once.']], { enabled: true }],
    ['POST', '/session-repair', 'Forget the stored encryption session and device list of ONE contact, so a fresh session is negotiated on the next send. Never touches the connection\'s own login or any other contact. By hand only.', [['chat', 'text', 'A phone number with country code, digits only.']], { chat: '254700000000' }, 'Use it when messages to one contact keep showing Waiting for this message.'],
    ['GET', '/selfcmd/settings', 'Self-chat command settings, hard limits and the command list (words, aliases, usage and examples).', [], null, 'Off by default.'],
    ['PUT', '/selfcmd/settings', 'Switch self-chat commands on or off and set the marker.', [['enabled', 'true or false, optional', 'Commands are read only when this is true.'], ['marker', 'text, optional', '2 to 12 characters, no spaces, not only letters or digits. Default !!']], { enabled: true, marker: '!!' }, 'Only messages you write in the chat with your own number that start with the marker are read. At most 30 commands per hour and 60 replies per day.'],
    ['GET', '/health', 'Server health. Needs no key.', [], null],
  ] },
];

// Every send that carries a message accepts ignorePause (human takeover). It is
// for deliberate sends by the owner and is not for bots.
const IGNORE_PAUSE = ['ignorePause', 'true or false, optional', 'Sends even to a paused chat or a human-only number. For deliberate sends by you, not for bots.'];
for (const g of GROUPS) {
  if (g.id !== 'send') continue;
  for (const it of g.items) if (!/\/send\/(typing|read)$/.test(it[1])) it[3] = [...it[3], IGNORE_PAUSE];
}

const FALLBACK_EVENTS = ['message.received', 'message.status', 'message.reaction', 'message.deleted', 'message.edited', 'status.received', 'group.participants.update', 'group.updated', 'call.received', 'contact.updated', 'presence.update', 'status.auto_viewed', 'status.auto_liked', 'chat.paused', 'chat.resumed'];

const METHOD_KIND = { GET: 'info', POST: 'success', PUT: 'warning', DELETE: 'danger' };

function curlFor(method, path, body) {
  const url = `${BASE_URL}${path}`;
  const lines = [`curl -X ${method} "${url}" \\`, `  -H "X-API-Key: ${KEY}"`];
  if (body) { lines[1] += ' \\'; lines.push('  -H "Content-Type: application/json" \\', `  -d '${JSON.stringify(body)}'`); }
  return lines.join('\n');
}
function n8nFor(method, path, body) {
  const lines = [`Method: ${method}`, `URL: ${BASE_URL}${path}`, `Header: X-API-Key = ${KEY}`];
  if (body) lines.push('Send Body: on, Body Content Type: JSON', `JSON: ${JSON.stringify(body)}`);
  return lines.join('\n');
}

function endpoint([method, path, summary, fields, body, note]) {
  const d = el('details', { class: 'endpoint' });
  d.dataset.search = `${method} ${path} ${summary}`.toLowerCase();
  d.append(el('summary', null, badge(method, METHOD_KIND[method] || 'neutral'), el('span', { class: 'endpoint-path', text: path }), el('span', { class: 'endpoint-note', text: summary })));
  const parts = [];
  if (fields.length) parts.push(kvList(fields.map(([n, t, nt]) => [n, `${t}${nt ? `. ${nt}` : ''}`])));
  else parts.push(el('p', { class: 'endpoint-note', text: 'No fields.' }));
  if (note) parts.push(el('p', { class: 'endpoint-note', text: note }));
  parts.push(codeBlock(curlFor(method, path, body), 'curl'), codeBlock(n8nFor(method, path, body), 'n8n HTTP Request node'));
  d.append(el('div', { class: 'endpoint-body' }, parts));
  return d;
}

const VERIFY = `// n8n Code node, mode "Run Once for All Items".
// In the Webhook node, open Options and turn on "Raw Body".
// n8n must allow the crypto module (NODE_FUNCTION_ALLOW_BUILTIN=crypto).
const crypto = require('crypto');
const SECRET = 'YOUR_SIGNING_SECRET';

const headers = $input.first().json.headers;
const raw = (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8');
const ts = headers['x-advix-timestamp'];
const given = headers['x-advix-signature'] || '';
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(ts + '.' + raw).digest('hex');

const same = given.length === expected.length &&
  crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
if (!same || !fresh) throw new Error('Rejected: bad signature or old timestamp');

return [{ json: JSON.parse(raw) }];`;

const HISTORY_FOUND = `{
  "success": true,
  "found": true,
  "chat": "254700000000",
  "count": 2,
  "messages": [
    { "id": "MSG1", "at": "2026-10-17T09:00:00.000Z", "timestamp": 1760691600000, "ageSeconds": 300,
      "from": "contact", "direction": "in", "type": "text", "text": "Is the room available?", "quotedId": null },
    { "id": "MSG2", "at": "2026-10-17T09:01:00.000Z", "timestamp": 1760691660000, "ageSeconds": 240,
      "from": "bot", "direction": "out", "type": "text", "text": "Yes, it is.", "quotedId": "MSG1" }
  ]
}`;

const HISTORY_NONE = `{
  "success": true,
  "found": false,
  "chat": "254700000000",
  "count": 0,
  "messages": [],
  "note": "No messages recorded with this number. You have either never talked to them, or the last conversation is older than 25 hours."
}`;

const PAYLOAD = `{
  "event": "message.received",
  "connectionId": "CONNECTION_ID",
  "connectionName": "my-number",
  "timestamp": 1760000000000,
  "data": {
    "chatId": "254700000000@s.whatsapp.net",
    "messageId": "MESSAGE_ID",
    "fromMe": false,
    "senderPhone": "254700000000",
    "pushName": "Amy",
    "isGroup": false,
    "type": "text",
    "text": "Hello",
    "media": null
  }
}`;

export async function renderApiRef() {
  const head = pageHeader({ title: 'API reference', sub: 'Everything a connection can do over HTTP. Each connection has its own API key and every call acts on that one connection.' });
  let events = FALLBACK_EVENTS;
  try { const d = await api.get('/sessions'); if (d.eventTypes && d.eventTypes.length) events = d.eventTypes; } catch { /* the built-in list is shown */ }

  const list = el('div', { class: 'stack' });
  const none = el('div', { hidden: true }, emptyState({ iconName: 'search', title: 'No endpoint matches', text: 'Try a shorter word, such as "group" or "status".' }));
  const groupNodes = GROUPS.map((g) => {
    const items = g.items.map(endpoint);
    const wrap = el('section', { class: 'stack-sm' }, el('h2', { class: 'card-title', text: g.title }), items);
    return { wrap, items };
  });
  groupNodes.forEach((g) => list.append(g.wrap));

  const s = searchBox({ label: 'Search endpoints', placeholder: 'Search endpoints, for example "group"', delay: 120, onInput: (v) => {
    const q = v.toLowerCase();
    let shown = 0;
    groupNodes.forEach((g) => {
      let any = 0;
      g.items.forEach((d) => { const hit = !q || d.dataset.search.includes(q); d.hidden = !hit; if (hit) { any += 1; if (q) d.open = true; } else d.open = false; });
      g.wrap.hidden = any === 0;
      shown += any;
    });
    none.hidden = shown !== 0;
  } });

  const intro = card({ title: 'Using the API', body: el('div', { class: 'stack' },
    kvList([['Base URL', BASE_URL], ['Key header', 'X-API-Key'], ['Format', 'JSON, or a multipart form when you upload a file']]),
    el('div', { class: 'prose' },
      el('p', { text: 'Create a connection, then copy its API key from the Webhook and keys tab. The key identifies that one connection, so no connection name is needed in the address. Replace YOUR_API_KEY in the examples with it.' }),
      el('p', { text: 'Phone numbers are digits with the country code. Names in capitals, such as CHAT_ID, stand for a value you fill in.'  })),
    codeBlock(`curl "${BASE_URL}/session" \\\n  -H "X-API-Key: ${KEY}"`, 'First call')) });

  const replies = card({ title: 'Replies: 200, 202 and 429', body: el('div', { class: 'prose' },
    el('p', { text: 'Every send goes through the safety engine, which paces messages like a person and keeps each number inside its limits.' }),
    el('ul', null,
      el('li', { text: '200: the action was carried out. For a send, the answer includes the message id.' }),
      el('li', { text: '202: the action is queued. The answer has queueId, a reason and estimatedWaitSeconds. It will go out when the limits allow, and a send.completed or send.failed webhook event reports the outcome. Do not send it again.' }),
      el('li', { text: '429: refused for now, for example a daily limit or a protected pause. The answer names the rule and has retryAfterSeconds, and the Retry-After header carries the same number of seconds. Wait that long before trying again.' }),
      el('li', { text: '409: awaiting_reply. You already sent a cold message to this number and it has not replied, so a second one is refused until it does.' }),
      el('li', { text: '422: the number is not on WhatsApp, so nothing was sent. The same key with a different request also answers 422 (see below).' }),
      el('li', { text: '410 on a file link: the file was deleted. Media files live for 7 minutes.' }))) });

  const idem = card({ title: 'Sending twice by accident', body: el('div', { class: 'prose' },
    el('p', { text: 'Send routes accept an optional Idempotency-Key header, or an idempotencyKey field in the JSON body, up to 128 characters. If the same key arrives for the same connection within 3 minutes, nothing is sent again: the original answer comes back with duplicate set to true, and a 202 answer repeats the same queueId. If the first request is still running, the second waits and gets the same result.' }),
    el('p', { text: 'The same key with a different request answers 422. Only successful answers are remembered, and keys are kept in memory for exactly 3 minutes. For file uploads, send the key as a header.' })) });

  const hooks = card({ title: 'Webhook events', sub: 'Events are sent to the address set on the connection, signed with its signing secret.', body: el('div', { class: 'stack' },
    el('div', { class: 'cluster' }, events.concat(['send.completed', 'send.failed', 'webhook.test']).map((e) => el('span', { class: 'chip', text: e }))),
    el('p', { class: 'fine-print', text: 'Which events a connection receives is chosen on its Webhook and keys tab. send.completed and send.failed report the outcome of queued actions.' }),
    codeBlock(PAYLOAD, 'Payload shape (the data field changes with the event)'),
    el('p', { class: 'fine-print', text: 'A failed delivery is retried after about 5 seconds, 20 seconds, 60 seconds and then every 2 minutes, but only while the event is younger than the connection\'s retry window (0 to 5 minutes, default 5). After that it is deleted and never sent later. A 404 or 410 answer drops the event at once, and other 4xx answers except 408 and 429 are not retried. Events that were held back carry delayed: true and ageSeconds next to timestamp, and are replayed oldest first, 1 to 3 seconds apart.' }),
    el('p', { class: 'fine-print', text: 'Headers on every delivery: X-ADVIX-Event, X-ADVIX-Delivery, X-ADVIX-Timestamp (seconds) and X-ADVIX-Signature.' })) });

  const hist = card({ title: 'Chat history as an AI agent tool', body: el('div', { class: 'stack' },
    el('div', { class: 'prose' },
      el('p', { text: 'Turn on Chat history for a connection (Conversations tab). Then give your n8n AI agent an HTTP Request Tool with these settings, and describe it as: Reads the last 12 messages of a personal chat, from the contact, the bot or the owner. Input: the phone number.' }),
      el('p', { text: 'Method GET, URL ' + BASE_URL + '/history, header X-API-Key with your key (shown here as YOUR_API_KEY), and one query parameter named chat that the agent fills in with the phone number. Messages are kept for 25 hours at most, 12 per chat, and only for personal chats.' })),
    codeBlock(HISTORY_FOUND, 'Answer when there are messages'),
    codeBlock(HISTORY_NONE, 'Answer when there are none (also when the feature is off or the chat is human only, with a different note)')) });

  const sig = card({ title: 'Verify the signature', body: el('div', { class: 'stack' },
    el('div', { class: 'prose' },
      el('p', { text: 'Each delivery is signed so you know it came from this gateway. The signature is "sha256=" followed by the HMAC-SHA256 of the timestamp, a dot, and the exact raw body, using the connection\'s signing secret.' }),
      el('p', { text: 'Compute it on the raw body, not on parsed JSON, compare in constant time, and reject old timestamps. The example works in an n8n Code node.' })),
    codeBlock(VERIFY, 'n8n Code node')) });

  const top = el('div', { class: 'stack-lg' }, intro, replies, idem, hooks, hist, sig,
    el('div', { class: 'stack' }, el('h2', { class: 'card-title', text: 'Endpoints' }), s.node, list, none));
  return { node: el('div', null, head, top), title: 'API reference' };
}
