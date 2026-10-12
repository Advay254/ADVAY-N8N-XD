'use strict';

// mergeParams:true. Mounted at /status (API key) and
// /sessions/:name/status (any named session).
const router  = require('express').Router({ mergeParams: true });
const log     = require('../log');
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { uploadSingleFile, fetchUrlMedia } = require('../media');
const { maxMediaBytes }    = require('../db/connections');
const { route }            = require('../http');
const V                    = require('../validate');

const STATUS_JID = 'status@broadcast';

// [PATCH] ── Read-receipts privacy check ──────────────────────────────
// Root cause of "view/react on statuses silently do nothing": WhatsApp's
// own account-level "Read Receipts" privacy toggle governs status view
// receipts too, not just chat read receipts — it's a single shared
// setting, there's no separate one for statuses. Baileys' readMessages()
// checks this same setting (see node_modules/@whiskeysockets/baileys/
// lib/Socket/messages-send.js): if it's off, every read receipt Baileys
// sends — including for statuses — goes out with type "read-self" instead
// of "read". A "read-self" receipt updates *your own* device state only;
// it is never delivered to the other party, so nothing shows up for them,
// and it can also stop WhatsApp's servers from registering you as a
// legitimate viewer of that status — which is very likely why the
// follow-up reaction silently does nothing too, since a react implies a
// prior, real view. None of this throws an error anywhere: Baileys
// considers a "read-self" receipt a completely successful send, so the
// HTTP call to /status/view or /status/react returns 200 either way. This
// helper surfaces that state directly in the response instead of leaving
// it invisible.
// [PATCH] Multi-session: this is now a per-session cache (Map), since each
// WhatsApp account has its own independent Read Receipts privacy setting —
// a single shared variable would leak one session's setting onto another.
const readReceiptsCache = new Map();
async function checkReadReceipts(connId, force = false) {
  try {
    if (readReceiptsCache.has(connId) && !force) return readReceiptsCache.get(connId);
    const settings = await getSock(connId).fetchPrivacySettings(force);
    const value = settings?.readreceipts || 'unknown';
    readReceiptsCache.set(connId, value);
    return value;
  } catch (e) {
    log.warn('Could not fetch privacy settings', { message: e.message });
    return 'unknown';
  }
}
const READ_RECEIPTS_WARNING =
  'Read Receipts are OFF for this WhatsApp account. WhatsApp uses this single ' +
  'setting for status views too — with it off, Baileys sends a "read-self" ' +
  'receipt that never reaches the other person, so views/reactions on ' +
  'statuses will appear to succeed here but never show up for them. Turn on ' +
  'Settings → Privacy → Read Receipts on the connected phone (this also ' +
  'affects normal chat read receipts, it isn\'t status-specific), or call ' +
  'POST .../status/privacy/read-receipts to enable it from here.';

// GET /status/privacy: check whether read receipts are actually on.
router.get('/privacy', checkConnection, route('GET /status/privacy', async (req, res) => {
  const readReceipts = await checkReadReceipts(req.connId, true);
  const enabled = readReceipts === 'all';
  res.json({ success: true, readReceipts, enabled, warning: enabled ? null : READ_RECEIPTS_WARNING });
}));

// POST /status/privacy/read-receipts: turn read receipts on (or off).
// This is one account-wide WhatsApp setting, so enabling it for statuses also
// enables it for ordinary chats. WhatsApp offers no way to split the two.
router.post('/privacy/read-receipts', checkConnection, route('POST /status/privacy/read-receipts', async (req, res) => {
  const enabled = V.bool(V.bodyOf(req).enabled, 'enabled', true);
  await getSock(req.connId).updateReadReceiptsPrivacy(enabled ? 'all' : 'none');
  const readReceipts = await checkReadReceipts(req.connId, true);
  log.info(`Read receipts privacy set to "${readReceipts}".`);
  res.json({ success: true, readReceipts });
}));

router.post('/text', checkConnection, route('POST /status/text', async (req, res) => {
  const b = V.bodyOf(req);
  const text = V.text(b.text, 'text', { max: 700 });
  const backgroundColor = V.hexColor(b.backgroundColor, 'backgroundColor', '#075E54');
  const font = V.int(b.font, 'font', { min: 0, max: 10, def: 0 });
  const result = await getSock(req.connId).sendMessage(STATUS_JID, { text, backgroundColor, font });
  log.info('Status text posted', { id: result.key.id });
  res.json({ success: true, messageId: result.key.id });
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
  const buffer = await statusMedia(req, b);
  const result = await getSock(req.connId).sendMessage(STATUS_JID, { image: buffer, caption });
  log.info('Status image posted', { id: result.key.id });
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/video', checkConnection, uploadSingleFile, route('POST /status/video', async (req, res) => {
  const b = V.bodyOf(req);
  const caption = V.text(b.caption, 'caption', { max: 700, required: false }) || '';
  const buffer = await statusMedia(req, b);
  const result = await getSock(req.connId).sendMessage(STATUS_JID, { video: buffer, caption });
  log.info('Status video posted', { id: result.key.id });
  res.json({ success: true, messageId: result.key.id });
}));

router.post('/react', checkConnection, route('POST /status/react', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  const emoji = V.emoji(b.emoji, 'emoji');
  await getSock(req.connId).sendMessage(STATUS_JID, { react: { text: emoji, key: { remoteJid: STATUS_JID, id: messageId, participant: owner } } });
  const readReceipts = await checkReadReceipts(req.connId);
  const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
  if (warning) log.warn('/status/react succeeded but read receipts are off; the reaction likely will not be visible.');
  res.json({ success: true, ...(warning && { warning }) });
}));

router.post('/view', checkConnection, route('POST /status/view', async (req, res) => {
  const b = V.bodyOf(req);
  const messageId = V.messageId(b.messageId);
  const participant = V.jid(b.participant, 'participant');
  await getSock(req.connId).readMessages([{ remoteJid: STATUS_JID, id: messageId, fromMe: false, participant }]);
  const readReceipts = await checkReadReceipts(req.connId);
  const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
  if (warning) log.warn('/status/view succeeded but read receipts are off; the view will not be visible to them.');
  res.json({ success: true, ...(warning && { warning }) });
}));

router.post('/like', checkConnection, route('POST /status/like', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  await getSock(req.connId).sendMessage(STATUS_JID, { react: { text: '\u2764\uFE0F', key: { remoteJid: STATUS_JID, id: messageId, participant: owner } } });
  const readReceipts = await checkReadReceipts(req.connId);
  const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
  if (warning) log.warn('/status/like succeeded but read receipts are off; the like likely will not be visible.');
  res.json({ success: true, ...(warning && { warning }) });
}));

router.post('/reply', checkConnection, route('POST /status/reply', async (req, res) => {
  const b = V.bodyOf(req);
  const owner = V.jid(b.statusOwnerJid, 'statusOwnerJid');
  const messageId = V.messageId(b.messageId);
  const text = V.text(b.text, 'text', { max: 4096 });
  const result = await getSock(req.connId).sendMessage(owner, { text, contextInfo: { stanzaId: messageId, participant: owner, remoteJid: STATUS_JID, quotedMessage: { conversation: '' } } });
  log.info('Status reply sent', { id: result.key.id });
  res.json({ success: true, messageId: result.key.id });
}));

module.exports = router;
