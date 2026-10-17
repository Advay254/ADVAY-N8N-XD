'use strict';

// mergeParams:true. Mounted at /status (API key) and
// /sessions/:name/status (any named session).
//
// All posting, viewing, reacting, liking and replying goes through the safety
// engine (see src/safety), each with its own daily limit.
const router  = require('express').Router({ mergeParams: true });
const log     = require('../log');
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { uploadSingleFile, fetchUrlMedia, downloadMedia } = require('../media');
const { unwrapMessage }    = require('../handler');
const { maxMediaBytes }    = require('../db/connections');
const { route }            = require('../http');
const store                = require('../store');
const safety               = require('../safety');
const { dispatch, messageId: pickMessageId } = require('../safety/dispatch');
const V                    = require('../validate');

const STATUS_JID = 'status@broadcast';

// ── Who a status post is addressed to ─────────────────────────────────
// WhatsApp delivers a status only to the people it is addressed to. Baileys
// sends to status@broadcast and needs the list of recipient JIDs as the
// `statusJidList` option; without it nobody but the account's own devices
// receives the post. The list is built from the connection's known contacts
// and chats (recent chats first), capped.
function audienceOrFail(connId) {
  const list = store.statusAudience(connId, safety.knownJids(connId));
  if (!list.length) {
    throw Object.assign(new Error(
      'This connection does not know any contacts yet, so a status post would reach nobody. Wait a minute after connecting for contacts to sync, or receive a message first, then try again.'),
    { name: 'ValidationError', statusCode: 409, expose: true });
  }
  return list;
}

// ── Read-receipts privacy check ───────────────────────────────────────
// WhatsApp's account-level "Read Receipts" privacy setting governs status
// views too. With it off, Baileys sends a "read-self" receipt, which updates
// only your own device and is never delivered to the status owner. The call
// still succeeds, so the response carries a warning instead of leaving this
// invisible. The value is cached per connection.
const readReceiptsCache = new Map();   // connection id -> { value, at }
const READ_RECEIPTS_KEEP_MS = require('../safety/constants').EVENT_RETENTION_MS;
async function checkReadReceipts(connId, force = false) {
  try {
    const hit = readReceiptsCache.get(connId);
    if (hit && !force && Date.now() - hit.at < READ_RECEIPTS_KEEP_MS) return hit.value;
    const settings = await getSock(connId).fetchPrivacySettings(force);
    const value = settings?.readreceipts || 'unknown';
    readReceiptsCache.set(connId, { value, at: Date.now() });
    return value;
  } catch (e) {
    log.warn('Could not fetch privacy settings', { message: e.message });
    return 'unknown';
  }
}
const READ_RECEIPTS_WARNING =
  'Read Receipts are OFF for this WhatsApp account. WhatsApp uses this single ' +
  'setting for status views too. With it off, Baileys sends a "read-self" ' +
  'receipt that never reaches the other person, so views and reactions on ' +
  'statuses appear to succeed here but never show up for them. Turn on ' +
  'Settings, Privacy, Read Receipts on the connected phone (this also ' +
  'affects normal chat read receipts, it is not status-specific), or call ' +
  'POST .../status/privacy/read-receipts to enable it from here.';

const warnShape = (connId, what) => async () => {
  const readReceipts = await checkReadReceipts(connId);
  if (readReceipts === 'all') return {};
  log.warn(`/status/${what} succeeded but read receipts are off; it will likely not be visible to them.`);
  return { warning: READ_RECEIPTS_WARNING };
};

router.get('/privacy', checkConnection, route('GET /status/privacy', async (req, res) => {
  const readReceipts = await checkReadReceipts(req.connId, true);
  const enabled = readReceipts === 'all';
  res.json({ success: true, readReceipts, enabled, warning: enabled ? null : READ_RECEIPTS_WARNING });
}));

// This is one account-wide WhatsApp setting, so enabling it for statuses also
// enables it for ordinary chats. WhatsApp offers no way to split the two.
router.post('/privacy/read-receipts', checkConnection, route('POST /status/privacy/read-receipts', async (req, res) => {
  const enabled = V.bool(V.bodyOf(req).enabled, 'enabled', true);
  safety.guard(req.connId);
  await getSock(req.connId).updateReadReceiptsPrivacy(enabled ? 'all' : 'none');
  const readReceipts = await checkReadReceipts(req.connId, true);
  log.info(`Read receipts privacy set to "${readReceipts}".`);
  res.json({ success: true, readReceipts });
}));

// Statuses received by this connection, newest first (bounded, in memory).
router.get('/received', checkConnection, route('GET /status/received', async (req, res) => {
  const limit = V.int(req.query.limit, 'limit', { min: 1, max: 200, def: 50 });
  const items = store.listStatuses(req.connId, limit);
  res.json({ success: true, returned: items.length, statuses: items });
}));

// One received status file, downloaded on request. Answers with a signed link
// that works for a short time; the file is deleted after 7 minutes.
router.post('/received/:messageId/media', checkConnection, route('POST /status/received/:messageId/media', async (req, res) => {
  const id = V.messageId(req.params.messageId);
  const raw = store.getMessage(STATUS_JID, id, req.connId);
  if (!raw || !raw.message) return res.status(404).json({ success: false, error: 'That status is no longer in the local cache.' });
  const out = await downloadMedia({ ...raw, message: unwrapMessage(raw.message) }, maxMediaBytes(req.connection));
  if (!out) return res.status(404).json({ success: false, error: 'That status has no file.' });
  if (out.skipped) return res.status(413).json({ success: false, error: out.reason || 'The file was skipped.' });
  if (out.error) return res.status(502).json({ success: false, error: 'WhatsApp did not return the file. It may have expired there.' });
  res.json({ success: true, media: { kind: out.type, mimetype: out.mimetype, filename: out.filename, fileSize: out.fileSize, url: out.url, expiresInSeconds: out.expiresInSeconds } });
}));

// ── Posting ───────────────────────────────────────────────────────────
router.post('/text', checkConnection, route('POST /status/text', async (req, res) => {
  const b = V.bodyOf(req);
  const text = V.text(b.text, 'text', { max: 700 });
  const backgroundColor = V.hexColor(b.backgroundColor, 'backgroundColor', '#075E54');
  const font = V.int(b.font, 'font', { min: 0, max: 10, def: 0 });
  safety.precheck(req.connId, { action: 'statusPost' });
  const statusJidList = audienceOrFail(req.connId);
  await dispatch(req, res, {
    action: 'statusPost',
    // Colour and font are message OPTIONS in Baileys; they are also kept in the
    // content for versions that read them there.
    run: async (sock) => {
      const result = await sock.sendMessage(STATUS_JID, { text, backgroundColor, font }, { backgroundColor, font, statusJidList });
      log.info('Status text posted', { id: result.key.id, recipients: statusJidList.length });
      return result;
    },
  }, (r) => ({ ...pickMessageId(r), recipients: statusJidList.length }));
}));

async function statusMedia(req, b) {
  if (req.file) return req.file.buffer;
  if (b.url === undefined || b.url === '') throw new V.ValidationError('Provide `file` or `url`.');
  const url = V.text(b.url, 'url', { max: 2048, multiline: false });
  return (await fetchUrlMedia(url, maxMediaBytes(req.connection))).buffer;
}

router.post('/image', checkConnection, uploadSingleFile, route('POST /status/image', async (req, res) => {
  const b = V.bodyOf(req);
  const caption = V.text(b.caption, 'caption', { max: 700, required: false }) || '';
  safety.precheck(req.connId, { action: 'statusPost' });
  const statusJidList = audienceOrFail(req.connId);
  const buffer = await statusMedia(req, b);
  await dispatch(req, res, {
    action: 'statusPost',
    run: async (sock) => {
      const result = await sock.sendMessage(STATUS_JID, { image: buffer, caption }, { statusJidList });
      log.info('Status image posted', { id: result.key.id, recipients: statusJidList.length });
      return result;
    },
  }, (r) => ({ ...pickMessageId(r), recipients: statusJidList.length }));
}));

router.post('/video', checkConnection, uploadSingleFile, route('POST /status/video', async (req, res) => {
  const b = V.bodyOf(req);
  const caption = V.text(b.caption, 'caption', { max: 700, required: false }) || '';
  safety.precheck(req.connId, { action: 'statusPost' });
  const statusJidList = audienceOrFail(req.connId);
  const buffer = await statusMedia(req, b);
  await dispatch(req, res, {
    action: 'statusPost',
    run: async (sock) => {
      const result = await sock.sendMessage(STATUS_JID, { video: buffer, caption }, { statusJidList });
      log.info('Status video posted', { id: result.key.id, recipients: statusJidList.length });
      return result;
    },
  }, (r) => ({ ...pickMessageId(r), recipients: statusJidList.length }));
}));

// ── Reacting, viewing, liking, replying ───────────────────────────────
// A reaction to a status is addressed to the status owner, so the owner is the
// recipient list for it.
function reactionKey(owner, messageId) {
  return { remoteJid: STATUS_JID, id: messageId, participant: owner, fromMe: false };
}

router.post('/react', checkConnection, route('POST /status/react', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  const emoji = V.emoji(b.emoji, 'emoji');
  await dispatch(req, res, {
    action: 'statusInteract',
    run: (sock) => sock.sendMessage(STATUS_JID, { react: { text: emoji, key: reactionKey(owner, messageId) } }, { statusJidList: [owner] }),
  }, warnShape(req.connId, 'react'));
}));

router.post('/view', checkConnection, route('POST /status/view', async (req, res) => {
  const b = V.bodyOf(req);
  const messageId = V.messageId(b.messageId);
  const participant = V.jid(b.participant, 'participant');
  await dispatch(req, res, {
    action: 'statusView',
    noHealth: true,
    refundOnFail: true,
    run: (sock) => sock.explicit.readMessages([{ remoteJid: STATUS_JID, id: messageId, fromMe: false, participant }]),
  }, warnShape(req.connId, 'view'));
}));

router.post('/like', checkConnection, route('POST /status/like', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  await dispatch(req, res, {
    action: 'statusInteract',
    run: (sock) => sock.sendMessage(STATUS_JID, { react: { text: '❤️', key: reactionKey(owner, messageId) } }, { statusJidList: [owner] }),
  }, warnShape(req.connId, 'like'));
}));

// A reply is an ordinary message to the status owner that quotes the status.
router.post('/reply', checkConnection, route('POST /status/reply', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  const text = V.text(b.text, 'text', { max: 4096 });
  const quotedStatus = store.getMessage(STATUS_JID, messageId, req.connId)
    || { key: reactionKey(owner, messageId), message: { conversation: '' } };
  await dispatch(req, res, {
    action: 'statusInteract', to: owner, typingChars: text.length,
    run: async (sock) => {
      const result = await sock.sendMessage(owner, { text }, { quoted: quotedStatus });
      log.info('Status reply sent', { id: result.key.id });
      return result;
    },
  });
}));

// Hourly sweep (src/retention.js).
router.sweep = (now = Date.now()) => {
  let n = 0;
  for (const [id, e] of readReceiptsCache) if (now - e.at >= READ_RECEIPTS_KEEP_MS) { readReceiptsCache.delete(id); n++; }
  return n;
};

module.exports = router;
