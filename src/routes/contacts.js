'use strict';

// [PATCH] mergeParams:true — mounted at both /contacts (default) and
// /sessions/:name/contacts (any named session).
const router = require('express').Router({ mergeParams: true });
const { getSock }                         = require('../connection');
const { checkConnection, resolveSession } = require('../middleware'); // [PATCH]
const { normalizeJid }    = require('../utils');
const { getAllContacts, getContact } = require('../store');

router.use(resolveSession); // [PATCH]

router.get('/', checkConnection, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit || '100', 10), 500);
    const offset = parseInt(req.query.offset || '0', 10);
    const search = req.query.search?.toLowerCase();
    let   all    = getAllContacts(req.sessionName);
    if (search) all = all.filter(c => c.name?.toLowerCase().includes(search) || c.notify?.toLowerCase().includes(search) || c.jid?.includes(search));
    res.json({ success: true, total: all.length, returned: Math.min(limit, all.length - offset), contacts: all.slice(offset, offset + limit) });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// Must be BEFORE /:jid to avoid 'blocklist' being treated as a JID
router.get('/blocklist', checkConnection, async (req, res) => {
  try {
    const blocklist = await getSock(req.sessionName).fetchBlocklist();
    res.json({ success: true, total: blocklist.length, blocklist });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:jid', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeJid(decodeURIComponent(req.params.jid));
    const contact = getContact(jid, req.sessionName);
    res.json({ success: true, jid, found: !!contact, contact: contact || { jid } });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:jid/profilepic', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.jid));
    const url = await getSock(req.sessionName).profilePictureUrl(jid, 'image');
    res.json({ success: true, jid, profilePicUrl: url });
  } catch { res.json({ success: true, jid: req.params.jid, profilePicUrl: null }); }
});

router.get('/:jid/status', checkConnection, async (req, res) => {
  try {
    const jid    = normalizeJid(decodeURIComponent(req.params.jid));
    const result = await getSock(req.sessionName).fetchStatus(jid);
    res.json({ success: true, jid, status: result?.status || null, setAt: result?.setAt || null });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// [PATCH] Check whether a number is registered on WhatsApp at all —
// distinct from /:jid which only reflects the LOCAL contact store.
router.get('/:jid/exists', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeJid(decodeURIComponent(req.params.jid));
    const [result] = (await getSock(req.sessionName).onWhatsApp(jid)) || [];
    res.json({ success: true, jid, registered: !!result?.exists, whatsappJid: result?.jid || null });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/:jid/block', checkConnection, async (req, res) => {
  try {
    const jid   = normalizeJid(decodeURIComponent(req.params.jid));
    const block = req.body.block !== false;
    await getSock(req.sessionName).updateBlockStatus(jid, block ? 'block' : 'unblock');
    res.json({ success: true, jid, blocked: block });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
