'use strict';

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { enqueue, isEventEnabled } = require('./webhook');
const { storeMessage }      = require('./store');
const store                 = require('./store');
const { downloadMedia }     = require('./media');
const connectionsDb         = require('./db/connections');
const safety                = require('./safety');
const jids                  = require('./jids');
const autostatus            = require('./autostatus');
const batching              = require('./batching');
const takeover              = require('./takeover');
const history               = require('./history');
const selfcmd               = require('./selfcmd');
const resend                = require('./resend');
const viewonce              = require('./viewonce');
const interactiveReply      = require('./interactiveReply');

// [PATCH] Baileys WAMessageStatus ack levels, mapped to the same terms
// WhatsApp's own UI uses: single grey tick (sent), double grey (delivered),
// double blue (read), and the voice-note/view-once-specific "played".
const ACK_STATUS_MAP = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'played' };

// Messages that arrive with upsert type "append" are offline messages
// (received while this service was reconnecting) or the echo of messages this
// connection sent itself. Offline messages from other people are real news and
// are processed; anything older than this is old history and is ignored.
const APPEND_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SEEN_MAX = 5_000;
// Ids of messages already handled, per connection, with the time they were
// seen. An id is forgotten after 25 hours at the latest (see src/retention.js).
const { EVENT_RETENTION_MS } = require('./safety/constants');
const seenByConn = new Map();   // connection id -> Map(message id -> time)
function pruneSeen(now = Date.now()) {
  let n = 0;
  for (const [connId, m] of seenByConn) {
    for (const [id, t] of m) { if (now - t >= EVENT_RETENTION_MS) { m.delete(id); n++; } else break; }   // oldest first
    if (!m.size) seenByConn.delete(connId);
  }
  return n;
}

// connId is the connection's database id. Every event is queued for THIS
// connection's own webhook, signed with its own secret, and filtered by its
// own settings. Nothing is shared between connections.
function handleEvents(sock, connId) {

  const wantsMedia = () => {
    const row = connectionsDb.peek(connId);
    return row ? row.settings.downloadMedia : true;
  };

  // The same message can arrive twice (for example as an offline message and
  // again live). It is only handled once.
  let seen = seenByConn.get(connId);
  if (!seen) { seen = new Map(); seenByConn.set(connId, seen); }
  const firstTime = (id) => {
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.set(id, Date.now());
    if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value);
    return true;
  };

  // Human takeover: was this outgoing message typed by a person? It must be real
  // content (not a reaction, protocol or housekeeping message, not a status). The
  // ids of messages the gateway sent itself are excluded inside takeover.noteOutgoing.
  function humanReplyCheck(sock, message, type) {
    try {
      if (!takeover.isOn(connId)) return;
      const t = getMessageType(unwrapMessage(message.message));
      if (!HUMAN_CONTENT.has(t)) return;
      const jid = jidNormalizedUser(message.key.remoteJid);
      if (jid === 'status@broadcast') return;
      takeover.noteOutgoing(connId, {
        jid, id: message.key.id, at: toMs(message.messageTimestamp), viaAppend: type === 'append',
        alt: message.key.remoteJidAlt,
        selfJids: [sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean).map(safeNormalize),
      });
    } catch { /* never stops message handling */ }
  }

  // Chat history (off unless switched on for this connection). Capturing only
  // queues a write in memory; nothing here waits for the database, the webhook or
  // batching, and it never changes what is delivered.
  function historyCapture(sock, message) {
    try {
      if (!history.isOn(connId)) return;
      const content = unwrapMessage(message.message);
      const type = getMessageType(message.message);
      // An edit or a delete for everyone that arrives as a protocol message.
      if (type === 'protocol') {
        const pm = content.protocolMessage || {};
        if ((pm.type === 0 || pm.type === 'REVOKE') && pm.key && pm.key.id) history.onDeleted(connId, pm.key.id);
        return;
      }
      if (!history.STORE_TYPES.has(type)) return;
      const jid = safeNormalize(message.key.remoteJid);
      if (!jid || jid === 'status@broadcast') return;
      const o = {
        jid, alt: message.key.remoteJidAlt, id: message.key.id, at: toMs(message.messageTimestamp), type,
        text: historyText(content, type), quotedId: extractQuotedId(content),
        selfJids: [sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean).map(safeNormalize),
      };
      if (message.key.fromMe) history.noteOutgoingSeen(connId, o); else history.noteIncoming(connId, o);
    } catch { /* never stops message handling */ }
  }

  // Messages of one chat are handled one after the other while batching is on,
  // so a photo can never overtake the text that came before it.
  const order = new Map();   // chat jid -> promise of the last queued piece of work
  function inOrder(chat, work) {
    const run = (order.get(chat) || Promise.resolve()).then(work).catch(() => {});
    order.set(chat, run);
    run.then(() => { if (order.get(chat) === run) order.delete(chat); });
    return run;
  }

  // Batching on: a plain text message joins the pending batch of its chat. Any
  // other message flushes that batch first and is then delivered as a normal
  // message.received event, in the original order. Media is never held.
  async function handleBatchable(sock, message, msgContent, jid) {
    const type = getMessageType(msgContent);
    const text = type === 'text' ? extractText(msgContent) : '';
    if (type === 'text' && text.trim() && batching.isOn(connId)) {
      const payload = await buildMessagePayload(sock, message, msgContent, jid, false, connId);
      if (batching.isOn(connId)) {
        batching.add(connId, jid, { id: message.key.id, text: payload.text, timestamp: payload.timestamp, quotedId: payload.quotedMessageId || null, payload });
        return;
      }
      enqueue(connId, 'message.received', payload);   // switched off while this was being prepared
      return;
    }
    // Housekeeping (an edit or a revoke arriving as a protocol message) is not a
    // message from the person, so it does not cut a batch short.
    if (type !== 'protocol') batching.flushChat(connId, jid, 'other message');
    const payload = await buildMessagePayload(sock, message, msgContent, jid, wantsMedia(), connId);
    enqueue(connId, 'message.received', payload);
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const message of messages) {
      try {
        if (!message.message) continue;
        // Self-chat commands (off unless switched on): a message of the owner in the chat with
        // their own number that starts with the marker is a command. It is handled there and
        // goes no further. Everything else, including every other self-chat message, continues.
        if (message.key.fromMe && selfcmd.consider(connId, sock, message, type)) continue;
        // Human takeover looks at outgoing messages BEFORE the skip logic below:
        // a message sent by a person from the phone is the signal that starts a pause.
        if (message.key.fromMe) humanReplyCheck(sock, message, type);
        // The echo of a message this gateway sent (upsert type append) is kept in memory so a
        // recipient's retry request can be answered. It is skipped just below; this only records it.
        if (message.key.fromMe) resend.noteSent(connId, message);
        // Chat history sees outgoing messages (typed on the phone, or the echo of a
        // gateway send) before the skip logic too; storing by message id makes a
        // second sighting harmless.
        if (message.key.fromMe) historyCapture(sock, message);
        if (type === 'append') {
          // The echo of our own sends also arrives as "append"; never forward it.
          if (message.key.fromMe) continue;
          if (Date.now() - toMs(message.messageTimestamp) > APPEND_MAX_AGE_MS) { historyCapture(sock, message); continue; }   // too old for an event, still recent enough for the history
        }
        if (!firstTime(message.key.id)) continue;

        const msgContent = unwrapMessage(message.message);
        const jid = jidNormalizedUser(message.key.remoteJid);
        storeMessage(jid, message, connId);
        learnMapping(connId, message.key);

        // The safety engine learns who has messaged this number: people who
        // wrote to us are replies, not cold outreach.
        if (!message.key.fromMe && jid !== 'status@broadcast' && jids.isIndividual(jid)) {
          safety.noteInbound(connId, [jid, message.key.remoteJidAlt, store.pnForLid(connId, jid), store.lidForPn(connId, jid)].filter(Boolean), toMs(message.messageTimestamp));
        }

        // A number seen only through a shared group is remembered (memory, 25 hours)
        // so cold outreach to it can be limited more tightly.
        if (!message.key.fromMe && jid.endsWith('@g.us') && message.key.participant) {
          const who = jidNormalizedUser(message.key.participant);
          safety.noteGroupSeen(connId, [who, message.key.participantAlt, store.pnForLid(connId, who), store.lidForPn(connId, who)].filter(Boolean), toMs(message.messageTimestamp));
        }

        // View once (off unless switched on for this connection): the photo, video or voice note is
        // kept encrypted for 24 hours after it was sent. It runs on its own and never delays the message.
        if (!message.key.fromMe && jid !== 'status@broadcast' && viewonce.isOn(connId) && viewonce.detect(message.message)) {
          const senderJid = jidNormalizedUser(message.key.participant || jid);
          Promise.resolve().then(() => phoneOf(sock, connId, senderJid, [message.key.participantAlt, message.key.remoteJidAlt]))
            .catch(() => null).then((phone) => viewonce.capture(sock, connId, message, { phone })).catch(() => {});
        }

        // Chat history: stored at once, whatever takeover or batching do with the event.
        if (!message.key.fromMe) historyCapture(sock, message);

        // A chat paused for the human, or a number on the human-only list: nothing
        // about it reaches the webhook (the bookkeeping above still happened).
        if (takeover.isSilenced(connId, jid)) continue;

        if (jid === 'status@broadcast') { await handleStatus(sock, message, msgContent, connId, wantsMedia()); continue; }
        if (msgContent.reactionMessage) {
          const who = message.key.participant || jid;
          enqueue(connId, 'message.reaction', {
            chatId: jid, reactedMessageId: msgContent.reactionMessage.key?.id || null,
            emoji: msgContent.reactionMessage.text, sender: jidNormalizedUser(who),
            senderPhone: await phoneOf(sock, connId, jidNormalizedUser(who), [message.key.participantAlt, message.key.remoteJidAlt]),
            fromMe: message.key.fromMe, timestamp: toMs(message.messageTimestamp),
          });
          continue;
        }
        if (!isEventEnabled(connId, 'message.received')) continue;
        // Message batching (off unless switched on for this connection): only
        // messages from another person in a direct chat take part. Everything
        // else (groups, our own messages) is delivered exactly as before.
        if (!message.key.fromMe && jids.isIndividual(jid) && batching.isOn(connId)) {
          await inOrder(jid, () => handleBatchable(sock, message, msgContent, jid));
          continue;
        }
        const payload = await buildMessagePayload(sock, message, msgContent, jid, wantsMedia(), connId);
        enqueue(connId, 'message.received', payload);
      } catch { /* one bad message must not stop the rest of the batch */ }
    }
  });

  // Conversations that already existed before this service saw them count as
  // known contacts, not cold outreach. A chat the gateway itself started by cold
  // outreach does not count: the engine keeps that number cold until it replies.
  const markChats = (chats) => {
    for (const c of chats || []) {
      if (c && c.id && jids.isIndividual(jidNormalizedUser(c.id))) {
        const ts = toMs(c.conversationTimestamp, true);
        safety.noteKnown(connId, jidNormalizedUser(c.id), ts || 1);
      }
    }
  };
  sock.ev.on('chats.upsert', markChats);
  sock.ev.on('messaging-history.set', ({ chats }) => markChats(chats));

  sock.ev.on('messages.update', updates => {
    for (const { key, update } of updates) {
      if (update.message === null) {
        if (key.remoteJid === 'status@broadcast') autostatus.onDeleted(connId, key.id);
        else { batching.onDeleted(connId, safeNormalize(key.remoteJid), key.id); history.onDeleted(connId, key.id); }   // removed from a pending batch, and from the history
        enqueue(connId, 'message.deleted', { chatId: key.remoteJid, messageId: key.id, fromMe: key.fromMe, participant: key.participant || null });
        continue;
      }
      const edited = update.editedMessage?.message?.protocolMessage?.editedMessage;
      if (edited) {
        const newText = edited.conversation || edited.extendedTextMessage?.text || '';
        batching.onEdited(connId, safeNormalize(key.remoteJid), key.id, newText);   // a pending batch uses the new text
        history.onEdited(connId, key.id, newText);
        enqueue(connId, 'message.edited', { chatId: key.remoteJid, messageId: key.id, newText, fromMe: key.fromMe });
      }
      // Real delivery/read tracking: "success: true" from /send/* only means
      // Baileys accepted the send, not that it arrived.
      if (typeof update.status === 'number') {
        const status = ACK_STATUS_MAP[update.status];
        if (status) enqueue(connId, 'message.status', { chatId: key.remoteJid, messageId: key.id, status });
      }
    }
  });

  sock.ev.on('group-participants.update', ({ id, participants, action }) => {
    try {
      const forms = [];
      for (const p of participants || []) {
        if (typeof p === 'string') forms.push(p);
        else if (p && typeof p === 'object') { if (p.id) forms.push(p.id); if (p.phoneNumber) forms.push(p.phoneNumber); if (p.lid) forms.push(p.lid); }
      }
      if (forms.length) safety.noteGroupSeen(connId, forms.map(f => { try { return jidNormalizedUser(f); } catch { return f; } }));
    } catch { /* never let this break the webhook event */ }
    enqueue(connId, 'group.participants.update', { groupId: id, participants, action });
  });

  sock.ev.on('groups.update', updates => {
    for (const update of updates) enqueue(connId, 'group.updated', update);
  });

  sock.ev.on('call', calls => {
    for (const call of calls) {
      enqueue(connId, 'call.received', {
        callId: call.id, from: call.from, status: call.status,
        isVideo: call.isVideo, timestamp: call.date ? new Date(call.date).getTime() : Date.now(),
      });
    }
  });

  sock.ev.on('contacts.update', contacts => {
    if (!isEventEnabled(connId, 'contact.updated')) return;
    for (const c of contacts) {
      enqueue(connId, 'contact.updated', { jid: c.id, name: c.name || null, pushName: c.notify || null });
    }
  });

  sock.ev.on('presence.update', ({ id, presences }) => {
    enqueue(connId, 'presence.update', { chatId: id, presences });
  });
}

// Content types that count as a message a person typed or sent (human takeover).
const HUMAN_CONTENT = new Set(['text', 'image', 'video', 'audio', 'document', 'sticker', 'location', 'live_location', 'contact', 'contacts', 'poll', 'video_note']);

// The text kept for the history: the text or caption, or a title for the types
// that have one. Never a file, a key or a link.
function historyText(content, type) {
  if (type === 'location' || type === 'live_location') {
    const l = content.locationMessage || content.liveLocationMessage || {};
    return l.name || l.address || '';
  }
  if (type === 'contact') return (content.contactMessage && content.contactMessage.displayName) || '';
  if (type === 'contacts') return (content.contactsArrayMessage && content.contactsArrayMessage.displayName) || '';
  if (type === 'document') return extractText(content) || (content.documentMessage && content.documentMessage.fileName) || '';
  if (type === 'audio' || type === 'sticker' || type === 'video_note') return '';
  if (type === 'button_reply') {
    const b = content.buttonsResponseMessage || content.templateButtonReplyMessage || {};
    return b.selectedDisplayText || b.selectedButtonId || b.selectedId || '';
  }
  if (type === 'list_reply') return (content.listResponseMessage && (content.listResponseMessage.title || (content.listResponseMessage.singleSelectReply || {}).selectedRowId)) || '';
  return extractText(content);
}

function safeNormalize(jid) {
  try { return jid ? jidNormalizedUser(jid) : ''; } catch { return jid || ''; }
}

// ── Phone numbers and lid identifiers ────────────────────────────────────────────────────
// Newer WhatsApp versions can address a person by a "lid" instead of a phone
// number. Where Baileys exposes the phone-based form (alternative fields on the
// message key, a mapping store, or its own lid mapping) it is used, so
// payloads keep carrying real phone numbers.
function learnMapping(connId, key) {
  const pairs = [[key.remoteJid, key.remoteJidAlt], [key.participant, key.participantAlt]];
  for (const [a, b] of pairs) {
    if (!a || !b) continue;
    if (jids.isLid(a) && jids.isPn(b)) store.setLidPn(connId, a, b);
    else if (jids.isPn(a) && jids.isLid(b)) store.setLidPn(connId, b, a);
  }
}

async function phoneOf(sock, connId, jid, alts) {
  const j = jids.bare(jid);
  if (jids.isPn(j)) return jids.userPart(j);
  for (const a of alts || []) {
    if (jids.isPn(a)) { if (jids.isLid(j)) store.setLidPn(connId, j, a); return jids.userPart(a); }
  }
  if (jids.isLid(j)) {
    const known = store.pnForLid(connId, j);
    if (known) return jids.userPart(known);
    try {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(j);
      if (pn && jids.isPn(jids.bare(pn))) { store.setLidPn(connId, j, pn); return jids.userPart(pn); }
    } catch { /* not available in this Baileys version */ }
  }
  return jids.userPart(j);
}

async function buildMessagePayload(sock, message, msgContent, jid, downloadEnabled, connId) {
  const isGroup = jid.endsWith('@g.us');
  const sender  = jidNormalizedUser(message.key.participant || jid);
  const senderAlts = [message.key.participantAlt, isGroup ? null : message.key.remoteJidAlt];
  const payload = {
    chatId: jid, messageId: message.key.id, fromMe: message.key.fromMe,
    sender, senderPhone: await phoneOf(sock, connId, sender, senderAlts),
    senderLid: jids.isLid(sender) ? sender : (store.lidForPn(connId, sender) || null),
    pushName: message.pushName || null,
    isGroup, timestamp: toMs(message.messageTimestamp),
    type: getMessageType(msgContent), text: extractText(msgContent),
    quotedMessageId: extractQuotedId(msgContent), mentions: extractMentions(msgContent), media: null,
  };
  if (!isGroup) payload.chatPhone = await phoneOf(sock, connId, jid, [message.key.remoteJidAlt]);
  // An answer to a button, list or template message, and a vote in a poll (src/interactiveReply.js).
  const reply = interactiveReply.extractReply(msgContent);
  if (reply) payload.reply = reply;
  if (msgContent.pollUpdateMessage) payload.pollVote = interactiveReply.decodePollVote(sock, connId, message, msgContent, jid);
  if (downloadEnabled && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia({ ...message, message: msgContent }, connectionsDb.maxMediaBytesFor(connId)).catch(() => ({ error: 'Download failed.' }));
  }
  return payload;
}

async function handleStatus(sock, message, msgContent, connId, downloadEnabled) {
  const sender = jidNormalizedUser(message.key.participant || message.key.remoteJid);
  const type = getMessageType(msgContent);
  const payload = {
    sender, senderPhone: await phoneOf(sock, connId, sender, [message.key.participantAlt]),
    senderLid: jids.isLid(sender) ? sender : (store.lidForPn(connId, sender) || null),
    pushName: message.pushName || null,
    messageId: message.key.id, timestamp: toMs(message.messageTimestamp),
    type, text: extractText(msgContent), media: null,
  };
  // A deleted status arrives as a protocol message that points at the original.
  if (type === 'protocol') {
    payload.deletedMessageId = msgContent.protocolMessage?.key?.id || null;
    // Only a revoke is a deletion (an edit also carries the key). A deleted
    // status is never viewed automatically: its pending view and like are cancelled.
    const pt = msgContent.protocolMessage?.type;
    if (payload.deletedMessageId && (pt === 0 || pt === 'REVOKE')) autostatus.onDeleted(connId, payload.deletedMessageId);
  } else {
    autostatus.onStatus(connId, {
      id: message.key.id, poster: sender, posterPhone: payload.senderPhone,
      postedAt: payload.timestamp, type, fromMe: !!message.key.fromMe,
    });
  }
  const enabled = isEventEnabled(connId, 'status.received');
  if (enabled && downloadEnabled && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia({ ...message, message: msgContent }, connectionsDb.maxMediaBytesFor(connId)).catch(() => ({ error: 'Download failed.' }));
  }
  // Kept in a bounded in-memory log (newest first), without inline file data.
  const logged = { ...payload, receivedAt: Date.now() };
  if (logged.media && typeof logged.media === 'object') { logged.media = { ...logged.media }; delete logged.media.base64; }
  store.addStatus(connId, logged);
  if (enabled) enqueue(connId, 'status.received', payload);
}

function toMs(ts, allowZero) {
  if (!ts) return allowZero ? 0 : Date.now();
  let n;
  if (typeof ts === 'object') n = typeof ts.toNumber === 'function' ? ts.toNumber() : (ts.low || 0);
  else n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return allowZero ? 0 : Date.now();
  return n * 1000;
}

// ── Message content helpers ────────────────────────────────────────────────────────────
// Containers that only wrap the real message.
const WRAPPERS = [
  'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'documentWithCaptionMessage', 'deviceSentMessage', 'editedMessage',
];
// Keys that are encryption or housekeeping data, never the content itself.
const HOUSEKEEPING = new Set([
  'senderKeyDistributionMessage', 'messageContextInfo', 'fastRatchetKeySyncMessage',
  'appStateSyncKeyShare', 'appStateSyncKeyRequest', 'appStateFatalExceptionNotification',
  'reportingTokenInfo', 'messageSecret',
]);

function unwrapMessage(m) {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    let next = null;
    for (const w of WRAPPERS) {
      if (cur[w] && cur[w].message) { next = cur[w].message; break; }
    }
    if (!next) break;
    cur = next;
  }
  return cur || {};
}

const MSG_TYPE_MAP = {
  conversation: 'text', extendedTextMessage: 'text', imageMessage: 'image',
  videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document',
  stickerMessage: 'sticker', locationMessage: 'location', liveLocationMessage: 'live_location',
  contactMessage: 'contact', contactsArrayMessage: 'contacts', pollCreationMessage: 'poll',
  pollCreationMessageV2: 'poll', pollCreationMessageV3: 'poll',
  pollUpdateMessage: 'poll_vote', reactionMessage: 'reaction', protocolMessage: 'protocol',
  buttonsResponseMessage: 'button_reply', listResponseMessage: 'list_reply',
  templateButtonReplyMessage: 'button_reply', interactiveResponseMessage: 'button_reply', ptvMessage: 'video_note',
};

// The real content key. Housekeeping keys are skipped, so a message that
// carries senderKeyDistributionMessage next to an image is reported as "image".
function getMessageType(m) {
  if (!m) return 'unknown';
  const content = unwrapMessage(m);
  const keys = Object.keys(content).filter(k => !HOUSEKEEPING.has(k) && content[k] !== undefined && content[k] !== null);
  if (!keys.length) return 'unknown';
  const known = keys.find(k => MSG_TYPE_MAP[k]);
  const k = known || keys[0];
  return MSG_TYPE_MAP[k] || k;
}
function extractText(m) {
  if (!m) return '';
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption ||
    m.videoMessage?.caption || m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m.templateButtonReplyMessage?.selectedId ||
    m.interactiveResponseMessage?.body?.text ||
    m.pollCreationMessage?.name || m.pollCreationMessageV2?.name || m.pollCreationMessageV3?.name || '';
}
function extractQuotedId(m) {
  if (!m) return null;
  for (const k of ['extendedTextMessage','imageMessage','videoMessage','audioMessage','documentMessage','stickerMessage',
    'buttonsResponseMessage','listResponseMessage','templateButtonReplyMessage','interactiveResponseMessage']) {
    const id = m[k]?.contextInfo?.stanzaId;
    if (id) return id;
  }
  return null;
}
function extractMentions(m) {
  if (!m) return [];
  for (const k of ['extendedTextMessage','imageMessage','videoMessage','audioMessage','documentMessage']) {
    const mm = m[k]?.contextInfo?.mentionedJid;
    if (mm?.length) return mm;
  }
  return [];
}
function isMediaMessage(m) {
  return !!(m && (m.imageMessage || m.videoMessage || m.audioMessage || m.documentMessage || m.stickerMessage));
}

module.exports = { handleEvents, getMessageType, unwrapMessage, extractText, toMs, pruneSeen, forgetSeen: (connId) => seenByConn.delete(connId) };
