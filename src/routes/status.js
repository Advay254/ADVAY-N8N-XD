'use strict';

// [PATCH] mergeParams:true — mounted at both /status (default) and
// /sessions/:name/status (any named session).
const router  = require('express').Router({ mergeParams: true });
const multer  = require('multer');
const chalk   = require('chalk');
const setting = require('../../setting');
const { getSock }                         = require('../connection');
const { checkConnection, resolveSession } = require('../middleware'); // [PATCH]
const { normalizeJid }    = require('../utils');

const upload     = multer({ storage: multer.memoryStorage(), limits: { fileSize: setting.MAX_MEDIA_MB * 1024 * 1024, files: 1 } });
const STATUS_JID = 'status@broadcast';

router.use(resolveSession); // [PATCH]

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
async function checkReadReceipts(sessionName, force = false) {
  try {
    if (readReceiptsCache.has(sessionName) && !force) return readReceiptsCache.get(sessionName);
    const settings = await getSock(sessionName).fetchPrivacySettings(force);
    const value = settings?.readreceipts || 'unknown';
    readReceiptsCache.set(sessionName, value);
    return value;
  } catch (e) {
    console.error(chalk.red('⚠️  Could not fetch privacy settings:'), e.message);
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

// GET /status/privacy — check whether read receipts are actually on.
router.get('/privacy', checkConnection, async (req, res) => {
  try {
    const readReceipts = await checkReadReceipts(req.sessionName, true);
    const enabled = readReceipts === 'all';
    res.json({
      success: true,
      readReceipts,
      enabled,
      warning: enabled ? null : READ_RECEIPTS_WARNING,
    });
  } catch (e) {
    console.error(chalk.red('❌ /status/privacy failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /status/privacy/read-receipts — turn read receipts on (or off).
// Note this is one account-wide WhatsApp setting — enabling it for
// statuses also enables it for ordinary chats. There is no way to split
// the two; that's a WhatsApp platform limitation, not something this API
// can work around.
router.post('/privacy/read-receipts', checkConnection, async (req, res) => {
  try {
    const { enabled = true } = req.body;
    await getSock(req.sessionName).updateReadReceiptsPrivacy(enabled ? 'all' : 'none');
    const readReceipts = await checkReadReceipts(req.sessionName, true);
    console.log(chalk.green(`✅ Read receipts privacy set to "${readReceipts}".`));
    res.json({ success: true, readReceipts });
  } catch (e) {
    console.error(chalk.red('❌ /status/privacy/read-receipts failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/text', checkConnection, async (req, res) => {
  try {
    const { text, backgroundColor = '#075E54', font = 0 } = req.body;
    if (!text) return res.status(400).json({ success: false, error: '`text` is required.' });
    const result = await getSock(req.sessionName).sendMessage(STATUS_JID, { text, backgroundColor, font: parseInt(font,10)||0 });
    console.log(chalk.green('✅ Status text posted:'), result.key.id);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/text failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/image', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const content = req.file ? { image: req.file.buffer, caption } : { image: { url }, caption };
    const result  = await getSock(req.sessionName).sendMessage(STATUS_JID, content);
    console.log(chalk.green('✅ Status image posted:'), result.key.id);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/image failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/video', checkConnection, upload.single('file'), async (req, res) => {
  try {
    const { url, caption = '' } = req.body;
    if (!req.file && !url) return res.status(400).json({ success: false, error: 'Provide `file` or `url`.' });
    const content = req.file ? { video: req.file.buffer, caption } : { video: { url }, caption };
    const result  = await getSock(req.sessionName).sendMessage(STATUS_JID, content);
    console.log(chalk.green('✅ Status video posted:'), result.key.id);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/video failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/react', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, emoji } = req.body;
    if (!statusOwnerJid || !messageId || !emoji)
      return res.status(400).json({ success: false, error: '`statusOwnerJid`, `messageId`, and `emoji` are required.' });
    await getSock(req.sessionName).sendMessage(STATUS_JID, { react: { text: emoji, key: { remoteJid: STATUS_JID, id: messageId, participant: normalizeJid(statusOwnerJid) } } });
    const readReceipts = await checkReadReceipts(req.sessionName);
    const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
    if (warning) console.warn(chalk.yellow('⚠️  /status/react succeeded but read receipts are off — the reaction likely will not be visible.'));
    else console.log(chalk.green(`✅ Reacted ${emoji} to status ${messageId} from ${statusOwnerJid}.`));
    res.json({ success: true, ...(warning && { warning }) });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/react failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/view', checkConnection, async (req, res) => {
  try {
    const { messageId, participant } = req.body;
    if (!messageId || !participant)
      return res.status(400).json({ success: false, error: '`messageId` and `participant` are required.' });
    await getSock(req.sessionName).readMessages([{ remoteJid: STATUS_JID, id: messageId, fromMe: false, participant: normalizeJid(participant) }]);
    const readReceipts = await checkReadReceipts(req.sessionName);
    const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
    if (warning) console.warn(chalk.yellow('⚠️  /status/view succeeded but read receipts are off — the view will not be visible to them.'));
    else console.log(chalk.green(`✅ Viewed status ${messageId} from ${participant}.`));
    res.json({ success: true, ...(warning && { warning }) });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/view failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/like', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId } = req.body;
    if (!statusOwnerJid || !messageId)
      return res.status(400).json({ success: false, error: '`statusOwnerJid` and `messageId` are required.' });
    await getSock(req.sessionName).sendMessage(STATUS_JID, { react: { text: '❤️', key: { remoteJid: STATUS_JID, id: messageId, participant: normalizeJid(statusOwnerJid) } } });
    const readReceipts = await checkReadReceipts(req.sessionName);
    const warning = readReceipts !== 'all' ? READ_RECEIPTS_WARNING : undefined;
    if (warning) console.warn(chalk.yellow('⚠️  /status/like succeeded but read receipts are off — the like likely will not be visible.'));
    else console.log(chalk.green(`✅ Liked status ${messageId} from ${statusOwnerJid}.`));
    res.json({ success: true, ...(warning && { warning }) });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/like failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/reply', checkConnection, async (req, res) => {
  try {
    const { statusOwnerJid, messageId, text } = req.body;
    if (!statusOwnerJid || !messageId || !text)
      return res.status(400).json({ success: false, error: '`statusOwnerJid`, `messageId`, and `text` are required.' });
    const ownerJid = normalizeJid(statusOwnerJid);
    const result   = await getSock(req.sessionName).sendMessage(ownerJid, { text, contextInfo: { stanzaId: messageId, participant: ownerJid, remoteJid: STATUS_JID, quotedMessage: { conversation: '' } } });
    console.log(chalk.green('✅ Status reply sent:'), result.key.id);
    res.json({ success: true, messageId: result.key.id });
  } catch (e) {
    console.error(chalk.red('❌ POST /status/reply failed:'), e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
