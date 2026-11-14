'use strict';

// What a person answered (v1.6.4), added to the message.received event:
//
//   reply     a tap on a button, a row chosen from a list, or a template quick reply:
//             { kind: "button" | "list" | "interactive", id, title, description?, index?, data? }
//   pollVote  a vote in a poll: { pollMessageId, question, selectedOptions: ["Yes"], retracted, decoded }
//
// Both are extra fields. Nothing that was already in the event changed.
//
// A poll vote is encrypted for the poll's creator. It can only be read when this gateway still has the poll
// message: a poll sent through /send/poll is kept for retries for a short time (src/resend.js) and a poll
// received from someone else is in the recent message store. Otherwise the event still arrives, with
// pollVote.decoded false and the id of the poll, so a receiver can match it to its own records.

const crypto  = require('crypto');
const baileys = require('@whiskeysockets/baileys');
const store   = require('./store');

const clip = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');

function parseJson(s) {
  if (typeof s !== 'string' || !s || s.length > 8192) return null;
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

// The answer to a button, list or template message, or null when the message is not one.
function extractReply(m) {
  if (!m) return null;
  const br = m.buttonsResponseMessage;
  if (br) return { kind: 'button', id: clip(br.selectedButtonId, 256), title: clip(br.selectedDisplayText, 256) };
  const tr = m.templateButtonReplyMessage;
  if (tr) {
    const out = { kind: 'button', id: clip(tr.selectedId, 256), title: clip(tr.selectedDisplayText, 256) };
    if (Number.isInteger(tr.selectedIndex)) out.index = tr.selectedIndex;
    return out;
  }
  const lr = m.listResponseMessage;
  if (lr) {
    return { kind: 'list', id: clip(lr.singleSelectReply && lr.singleSelectReply.selectedRowId, 256), title: clip(lr.title, 256), description: clip(lr.description, 256) };
  }
  const ir = m.interactiveResponseMessage;
  if (ir) {
    const nf = ir.nativeFlowResponseMessage;
    const data = nf ? parseJson(nf.paramsJson) : null;
    const out = { kind: 'interactive', id: clip((data && (data.id || data.selected_id)) || (nf && nf.name) || '', 256), title: clip((ir.body && ir.body.text) || (data && data.display_text) || '', 256) };
    if (nf && nf.name) out.name = clip(nf.name, 64);
    if (data) out.data = data;
    return out;
  }
  return null;
}

const unwrap = (m) => {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    const next = (cur.ephemeralMessage && cur.ephemeralMessage.message) || (cur.viewOnceMessage && cur.viewOnceMessage.message)
      || (cur.viewOnceMessageV2 && cur.viewOnceMessageV2.message) || (cur.documentWithCaptionMessage && cur.documentWithCaptionMessage.message);
    if (!next) break;
    cur = next;
  }
  return cur || {};
};

const authorOf = (key, me) => (key.fromMe ? me : (key.participant || key.remoteJid)) || '';
const norm = (j) => { try { return j ? baileys.jidNormalizedUser(j) : ''; } catch { return j || ''; } };

// The poll the vote belongs to, as message content, or null.
function findPoll(connId, chatJid, pollKey) {
  const jidsToTry = [pollKey.remoteJid, chatJid].filter(Boolean);
  for (const j of jidsToTry) {
    const stored = store.getMessage(j, pollKey.id, connId);
    if (stored && stored.message) return unwrap(stored.message);
  }
  let sent = null;
  try { sent = require('./resend').getSent(connId, { id: pollKey.id }); } catch { sent = null; }
  return sent ? unwrap(sent) : null;
}

// A vote message, read. Returns the pollVote object (never throws).
function decodePollVote(sock, connId, message, msgContent, chatJid) {
  const upd = msgContent && msgContent.pollUpdateMessage;
  const pollKey = upd && upd.pollCreationMessageKey;
  if (!upd || !pollKey || !pollKey.id) return null;
  const out = { pollMessageId: pollKey.id, question: null, selectedOptions: [], retracted: false, decoded: false };
  try {
    const poll = findPoll(connId, chatJid, pollKey);
    if (!poll || typeof baileys.decryptPollVote !== 'function') return out;
    const creation = poll.pollCreationMessage || poll.pollCreationMessageV2 || poll.pollCreationMessageV3;
    const secret = (poll.messageContextInfo && poll.messageContextInfo.messageSecret) || null;
    if (!creation || !secret || !upd.vote) return out;
    out.question = clip(creation.name, 255);

    const meIds = [norm(sock.user && sock.user.id), norm(sock.user && sock.user.lid)].filter(Boolean);
    const creators = pollKey.fromMe ? meIds : [authorOf(pollKey, meIds[0] || '')];
    const voters = message.key.fromMe ? meIds
      : [message.key.participant, message.key.participantAlt, message.key.remoteJid, message.key.remoteJidAlt].filter(Boolean).map(norm);
    let vote = null;
    for (const creator of creators.length ? creators : ['']) {
      for (const voter of voters) {
        try {
          vote = baileys.decryptPollVote(upd.vote, { pollEncKey: secret, pollCreatorJid: creator, pollMsgId: pollKey.id, voterJid: voter });
          break;
        } catch { vote = null; }
      }
      if (vote) break;
    }
    if (!vote) return out;

    const hashes = new Map((creation.options || []).map((o) => [crypto.createHash('sha256').update(Buffer.from(String(o.optionName || ''))).digest('hex'), String(o.optionName || '')]));
    const picked = [];
    for (const h of vote.selectedOptions || []) {
      const name = hashes.get(Buffer.from(h).toString('hex'));
      if (name !== undefined) picked.push(clip(name, 100));
    }
    out.selectedOptions = picked;
    out.retracted = picked.length === 0;
    out.decoded = true;
    return out;
  } catch { return out; }
}

module.exports = { extractReply, decodePollVote };
