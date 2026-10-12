'use strict';

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { enqueue, isEventEnabled } = require('./webhook');
const { storeMessage }      = require('./store');
const { downloadMedia }     = require('./media');
const connectionsDb         = require('./db/connections');

// [PATCH] Baileys WAMessageStatus ack levels, mapped to the same terms
// WhatsApp's own UI uses: single grey tick (sent), double grey (delivered),
// double blue (read), and the voice-note/view-once-specific "played".
const ACK_STATUS_MAP = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'played' };

// connId is the connection's database id. Every event is queued for THIS
// connection's own webhook, signed with its own secret, and filtered by its
// own settings. Nothing is shared between connections.
function handleEvents(sock, connId) {

  const wantsMedia = () => {
    const row = connectionsDb.peek(connId);
    return row ? row.settings.downloadMedia : true;
  };

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const message of messages) {
      try {
        if (!message.message) continue;
        const msgContent =
          message.message.ephemeralMessage?.message ||
          message.message.viewOnceMessage?.message  ||
          message.message;
        const jid = jidNormalizedUser(message.key.remoteJid);
        storeMessage(jid, message, connId);
        if (jid === 'status@broadcast') { await handleStatus(message, msgContent, connId, wantsMedia()); continue; }
        if (msgContent.reactionMessage) {
          enqueue(connId, 'message.reaction', {
            chatId: jid, reactedMessageId: msgContent.reactionMessage.key?.id || null,
            emoji: msgContent.reactionMessage.text, sender: jidNormalizedUser(message.key.participant || jid),
            fromMe: message.key.fromMe, timestamp: toMs(message.messageTimestamp),
          });
          continue;
        }
        if (!isEventEnabled(connId, 'message.received')) continue;
        const payload = await buildMessagePayload(message, msgContent, jid, wantsMedia(), connId);
        enqueue(connId, 'message.received', payload);
      } catch { /* one bad message must not stop the rest of the batch */ }
    }
  });

  sock.ev.on('messages.update', updates => {
    for (const { key, update } of updates) {
      if (update.message === null) {
        enqueue(connId, 'message.deleted', { chatId: key.remoteJid, messageId: key.id, fromMe: key.fromMe, participant: key.participant || null });
        continue;
      }
      const edited = update.editedMessage?.message?.protocolMessage?.editedMessage;
      if (edited) {
        const newText = edited.conversation || edited.extendedTextMessage?.text || '';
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

async function buildMessagePayload(message, msgContent, jid, downloadEnabled, connId) {
  const isGroup = jid.endsWith('@g.us');
  const sender  = jidNormalizedUser(message.key.participant || jid);
  const payload = {
    chatId: jid, messageId: message.key.id, fromMe: message.key.fromMe,
    sender, senderPhone: sender.split('@')[0], pushName: message.pushName || null,
    isGroup, timestamp: toMs(message.messageTimestamp),
    type: getMessageType(msgContent), text: extractText(msgContent),
    quotedMessageId: extractQuotedId(msgContent), mentions: extractMentions(msgContent), media: null,
  };
  if (downloadEnabled && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message, connectionsDb.maxMediaBytesFor(connId)).catch(() => ({ error: 'Download failed.' }));
  }
  return payload;
}

async function handleStatus(message, msgContent, connId, downloadEnabled) {
  if (!isEventEnabled(connId, 'status.received')) return;
  const sender = jidNormalizedUser(message.key.participant || message.key.remoteJid);
  const payload = {
    sender, senderPhone: sender.split('@')[0], pushName: message.pushName || null,
    messageId: message.key.id, timestamp: toMs(message.messageTimestamp),
    type: getMessageType(msgContent), text: extractText(msgContent), media: null,
  };
  if (downloadEnabled && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message, connectionsDb.maxMediaBytesFor(connId)).catch(() => ({ error: 'Download failed.' }));
  }
  enqueue(connId, 'status.received', payload);
}

function toMs(ts) {
  if (!ts) return Date.now();
  const n = typeof ts === 'object' ? (ts.low || 0) : Number(ts);
  return n * 1000;
}

const MSG_TYPE_MAP = {
  conversation: 'text', extendedTextMessage: 'text', imageMessage: 'image',
  videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document',
  stickerMessage: 'sticker', locationMessage: 'location', liveLocationMessage: 'live_location',
  contactMessage: 'contact', contactsArrayMessage: 'contacts', pollCreationMessage: 'poll',
  pollUpdateMessage: 'poll_vote', reactionMessage: 'reaction', protocolMessage: 'protocol',
  buttonsResponseMessage: 'button_reply', listResponseMessage: 'list_reply',
};

function getMessageType(m) { if (!m) return 'unknown'; const k = Object.keys(m)[0]; return MSG_TYPE_MAP[k] || k || 'unknown'; }
function extractText(m) {
  if (!m) return '';
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption ||
    m.videoMessage?.caption || m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m.pollCreationMessage?.name || '';
}
function extractQuotedId(m) {
  if (!m) return null;
  for (const k of ['extendedTextMessage','imageMessage','videoMessage','audioMessage','documentMessage','stickerMessage']) {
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

module.exports = { handleEvents };
