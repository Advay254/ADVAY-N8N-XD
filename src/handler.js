'use strict';

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { sendWebhook }       = require('./webhook');
const { storeMessage }      = require('./store');
const { downloadMedia }     = require('./media');
const setting               = require('../setting');

// ─── Register all Baileys event listeners ────────────────────────────
function handleEvents(sock) {

  // ── New / incoming messages ────────────────────────────────────────
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const message of messages) {
      if (!message.message) continue;

      // Unwrap ephemeral and view-once wrappers so we see the real content
      const msgContent =
        message.message.ephemeralMessage?.message ||
        message.message.viewOnceMessage?.message  ||
        message.message;

      const jid = jidNormalizedUser(message.key.remoteJid);

      // Always store for quoted-reply lookup
      storeMessage(jid, message);

      // ── Status / story broadcast ─────────────────────────────────
      if (jid === 'status@broadcast') {
        await handleStatus(message, msgContent).catch(() => null);
        continue;
      }

      // ── Reaction messages ─────────────────────────────────────────
      if (msgContent.reactionMessage) {
        await sendWebhook('message.reaction', {
          chatId:           jid,
          reactedMessageId: msgContent.reactionMessage.key?.id || null,
          emoji:            msgContent.reactionMessage.text,   // '' = removed
          sender:           jidNormalizedUser(message.key.participant || jid),
          fromMe:           message.key.fromMe,
          timestamp:        toMs(message.messageTimestamp),
        }).catch(() => null);
        continue;
      }

      // ── Regular message ───────────────────────────────────────────
      const payload = await buildMessagePayload(message, msgContent, jid);
      await sendWebhook('message.received', payload).catch(() => null);
    }
  });

  // ── Message updated (edit / delete / read-receipt) ─────────────────
  sock.ev.on('messages.update', async updates => {
    for (const { key, update } of updates) {

      // Deletion: message field is explicitly set to null
      if (update.message === null) {
        await sendWebhook('message.deleted', {
          chatId:      key.remoteJid,
          messageId:   key.id,
          fromMe:      key.fromMe,
          participant: key.participant || null,
        }).catch(() => null);
        continue;
      }

      // Edit: protocolMessage carries the new text
      const edited =
        update.editedMessage?.message?.protocolMessage?.editedMessage;
      if (edited) {
        const newText =
          edited.conversation ||
          edited.extendedTextMessage?.text || '';
        await sendWebhook('message.edited', {
          chatId:    key.remoteJid,
          messageId: key.id,
          newText,
          fromMe:    key.fromMe,
        }).catch(() => null);
      }
    }
  });

  // ── Group participant changes (join / leave / promote / demote) ─────
  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    await sendWebhook('group.participants.update', {
      groupId: id,
      participants,
      action,   // 'add' | 'remove' | 'promote' | 'demote'
    }).catch(() => null);
  });

  // ── Group metadata changes (rename, description, settings) ──────────
  sock.ev.on('groups.update', async updates => {
    for (const update of updates) {
      await sendWebhook('group.updated', update).catch(() => null);
    }
  });

  // ── Incoming calls ──────────────────────────────────────────────────
  sock.ev.on('call', async calls => {
    for (const call of calls) {
      await sendWebhook('call.received', {
        callId:    call.id,
        from:      call.from,
        status:    call.status,   // offer | ringing | timeout | reject | accept
        isVideo:   call.isVideo,
        timestamp: call.date ? new Date(call.date).getTime() : Date.now(),
      }).catch(() => null);
    }
  });

  // ── Contacts updated ────────────────────────────────────────────────
  sock.ev.on('contacts.update', async contacts => {
    for (const contact of contacts) {
      await sendWebhook('contact.updated', {
        jid:      contact.id,
        name:     contact.name   || null,
        pushName: contact.notify || null,
      }).catch(() => null);
    }
  });

  // ── Presence (typing / online / offline) ────────────────────────────
  sock.ev.on('presence.update', async ({ id, presences }) => {
    await sendWebhook('presence.update', { chatId: id, presences }).catch(() => null);
  });
}

// ─── Build the payload for a regular inbound message ─────────────────
async function buildMessagePayload(message, msgContent, jid) {
  const isGroup = jid.endsWith('@g.us');
  const sender  = jidNormalizedUser(message.key.participant || jid);

  const payload = {
    chatId:           jid,
    messageId:        message.key.id,
    fromMe:           message.key.fromMe,
    sender,
    senderPhone:      sender.split('@')[0],
    pushName:         message.pushName  || null,
    isGroup,
    timestamp:        toMs(message.messageTimestamp),
    type:             getMessageType(msgContent),
    text:             extractText(msgContent),
    quotedMessageId:  extractQuotedId(msgContent),
    mentions:         extractMentions(msgContent),
    media:            null,
  };

  // Download media if enabled
  if (setting.AUTO_DOWNLOAD_MEDIA && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message).catch(e => ({ error: e.message }));
  }

  return payload;
}

// ─── Build the payload for a status/story update ─────────────────────
async function handleStatus(message, msgContent) {
  const sender = jidNormalizedUser(message.key.participant || message.key.remoteJid);
  const payload = {
    sender,
    senderPhone: sender.split('@')[0],
    pushName:    message.pushName || null,
    messageId:   message.key.id,
    timestamp:   toMs(message.messageTimestamp),
    type:        getMessageType(msgContent),
    text:        extractText(msgContent),
    media:       null,
  };

  if (setting.AUTO_DOWNLOAD_MEDIA && isMediaMessage(msgContent)) {
    payload.media = await downloadMedia(message).catch(e => ({ error: e.message }));
  }

  await sendWebhook('status.received', payload);
}

// ─── Helpers ─────────────────────────────────────────────────────────

/** Convert a Baileys messageTimestamp (seconds, possibly a Long) to JS ms. */
function toMs(ts) {
  if (!ts) return Date.now();
  const n = typeof ts === 'object' ? (ts.low || 0) : Number(ts);
  return n * 1000;
}

const MSG_TYPE_MAP = {
  conversation:            'text',
  extendedTextMessage:     'text',
  imageMessage:            'image',
  videoMessage:            'video',
  audioMessage:            'audio',
  documentMessage:         'document',
  stickerMessage:          'sticker',
  locationMessage:         'location',
  liveLocationMessage:     'live_location',
  contactMessage:          'contact',
  contactsArrayMessage:    'contacts',
  pollCreationMessage:     'poll',
  pollUpdateMessage:       'poll_vote',
  reactionMessage:         'reaction',
  protocolMessage:         'protocol',
  buttonsResponseMessage:  'button_reply',
  listResponseMessage:     'list_reply',
  orderMessage:            'order',
  productMessage:          'product',
};

function getMessageType(msgContent) {
  if (!msgContent) return 'unknown';
  const key = Object.keys(msgContent)[0];
  return MSG_TYPE_MAP[key] || key || 'unknown';
}

function extractText(msgContent) {
  if (!msgContent) return '';
  return (
    msgContent.conversation                                             ||
    msgContent.extendedTextMessage?.text                               ||
    msgContent.imageMessage?.caption                                   ||
    msgContent.videoMessage?.caption                                   ||
    msgContent.documentMessage?.caption                                ||
    msgContent.buttonsResponseMessage?.selectedButtonId                ||
    msgContent.listResponseMessage?.singleSelectReply?.selectedRowId   ||
    msgContent.pollCreationMessage?.name                               ||
    ''
  );
}

function extractQuotedId(msgContent) {
  if (!msgContent) return null;
  const contextHolders = [
    'extendedTextMessage',
    'imageMessage', 'videoMessage', 'audioMessage',
    'documentMessage', 'stickerMessage',
  ];
  for (const key of contextHolders) {
    const stanzaId = msgContent[key]?.contextInfo?.stanzaId;
    if (stanzaId) return stanzaId;
  }
  return null;
}

function extractMentions(msgContent) {
  if (!msgContent) return [];
  const holders = [
    'extendedTextMessage', 'imageMessage', 'videoMessage',
    'audioMessage', 'documentMessage',
  ];
  for (const key of holders) {
    const mentions = msgContent[key]?.contextInfo?.mentionedJid;
    if (mentions?.length) return mentions;
  }
  return [];
}

function isMediaMessage(msgContent) {
  if (!msgContent) return false;
  return !!(
    msgContent.imageMessage    ||
    msgContent.videoMessage    ||
    msgContent.audioMessage    ||
    msgContent.documentMessage ||
    msgContent.stickerMessage
  );
}

module.exports = { handleEvents };
