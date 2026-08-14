'use strict';

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { sendWebhook }       = require('./webhook');
const { storeMessage }      = require('./store');
const { downloadMedia }     = require('./media');
const setting               = require('../setting');

// [PATCH] Baileys WAMessageStatus ack levels, mapped to the same terms
// WhatsApp's own UI uses: single grey tick (sent), double grey (delivered),
// double blue (read), and the voice-note/view-once-specific "played".
const ACK_STATUS_MAP = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'played' };

// [PATCH] sessionName threaded through everywhere so every webhook fired
// from this session's socket resolves to *this session's* webhook_url,
// not always the "default" one. Defaults to 'default' so nothing about the
// single-session behavior changes for anyone not using extra sessions.
function handleEvents(sock, sessionName = 'default') {

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const message of messages) {
      if (!message.message) continue;
      const msgContent =
        message.message.ephemeralMessage?.message ||
        message.message.viewOnceMessage?.message  ||
        message.message;
      const jid = jidNormalizedUser(message.key.remoteJid);
      storeMessage(jid, message, sessionName);
      if (jid === 'status@broadcast') { await handleStatus(message, msgContent, sessionName).catch(() => null); continue; }
      if (msgContent.reactionMessage) {
        await sendWebhook('message.reaction', {
          chatId: jid, reactedMessageId: msgContent.reactionMessage.key?.id || null,
          emoji: msgContent.reactionMessage.text, sender: jidNormalizedUser(message.key.participant || jid),
          fromMe: message.key.fromMe, timestamp: toMs(message.messageTimestamp),
        }, sessionName).catch(() => null);
        continue;
      }
      const payload = await buildMessagePayload(message, msgContent, jid);
      await sendWebhook('message.received', payload, sessionName).catch(() => null);
    }
  });

  sock.ev.on('messages.update', async updates => {
    for (const { key, update } of updates) {
      if (update.message === null) {
        await sendWebhook('message.deleted', { chatId: key.remoteJid, messageId: key.id, fromMe: key.fromMe, participant: key.participant || null }, sessionName).catch(() => null);
        continue;
      }
      const edited = update.editedMessage?.message?.protocolMessage?.editedMessage;
      if (edited) {
        const newText = edited.conversation || edited.extendedTextMessage?.text || '';
        await sendWebhook('message.edited', { chatId: key.remoteJid, messageId: key.id, newText, fromMe: key.fromMe }, sessionName).catch(() => null);
      }
      // [PATCH] Real delivery/read tracking — previously "success: true" from
      // /send/* only meant Baileys accepted the send, not that it arrived.
      if (typeof update.status === 'number') {
        const status = ACK_STATUS_MAP[update.status];
        if (status) {
          await sendWebhook('message.status', { chatId: key.remoteJid, messageId: key.id, status }, sessionName).catch(() => null);
        }
      }
    }
  });

  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    await sendWebhook('group.participants.update', { groupId: id, participants, action }, sessionName).catch(() => null);
  });

  sock.ev.on('groups.update', async updates => {
    for (const update of updates) await sendWebhook('group.updated', update, sessionName).catch(() => null);
  });

  sock.ev.on('call', async calls => {
    for (const call of calls) {
      await sendWebhook('call.received', {
        callId: call.id, from: call.from, status: call.status,
        isVideo: call.isVideo, timestamp: call.date ? new Date(call.date).getTime() : Date.now(),
      }, sessionName).catch(() => null);
    }
  });

  sock.ev.on('contacts.update', async contacts => {
    for (const c of contacts) {
      await sendWebhook('contact.updated', { jid: c.id, name: c.name || null, pushName: c.notify || null }, sessionName).catch(() => null);
    }
  });

  sock.ev.on('presence.update', async ({ id, presences }) => {
    await sendWebhook('presence.update', { chatId: id, presences }, sessionName).catch(() => null);
  });
}

async function buildMessagePayload(message, msgContent, jid) {
  const isGroup = jid.endsWith('@g.us');
  const sender  = jidNormalizedUser(message.key.participant || jid);
  const payload = {
    chatId: jid, messageId: message.key.id, fromMe: message.key.fromMe,
    sender, senderPhone: sender.split('@')[0], pushName: message.pushName || null,
    isGroup, timestamp: toMs(message.messageTimestamp),
    type: getMessageType(msgContent), text: extractText(msgContent),
    quotedMessageId: extractQuotedId(msgContent), mentions: extractMentions(msgContent), media: null,
  };
  if (setting.AUTO_DOWNLOAD_MEDIA && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message).catch(e => ({ error: e.message }));
  }
  return payload;
}

async function handleStatus(message, msgContent, sessionName = 'default') {
  const sender = jidNormalizedUser(message.key.participant || message.key.remoteJid);
  const payload = {
    sender, senderPhone: sender.split('@')[0], pushName: message.pushName || null,
    messageId: message.key.id, timestamp: toMs(message.messageTimestamp),
    type: getMessageType(msgContent), text: extractText(msgContent), media: null,
  };
  if (setting.AUTO_DOWNLOAD_MEDIA && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message).catch(e => ({ error: e.message }));
  }
  await sendWebhook('status.received', payload, sessionName);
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
