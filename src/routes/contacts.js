'use strict';

// Mounted at /contacts (API key) and /sessions/:name/contacts (dashboard).
const router = require('express').Router({ mergeParams: true });
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { getAllContacts, getContact } = require('../store');
const { route }            = require('../http');
const V                    = require('../validate');

router.get('/', checkConnection, route('GET /contacts', async (req, res) => {
  const limit  = V.int(req.query.limit,  'limit',  { min: 1, max: 500, def: 100 });
  const offset = V.int(req.query.offset, 'offset', { min: 0, max: 1_000_000, def: 0 });
  const search = req.query.search === undefined ? '' : V.line(req.query.search, 'search', { max: 100, required: false })?.toLowerCase() || '';
  let all = getAllContacts(req.connId);
  if (search) {
    all = all.filter(c => c.name?.toLowerCase().includes(search) || c.notify?.toLowerCase().includes(search) || c.jid?.includes(search));
  }
  const page = all.slice(offset, offset + limit);
  res.json({ success: true, total: all.length, returned: page.length, contacts: page });
}));

// Must be BEFORE /:jid so 'blocklist' is not treated as a JID.
router.get('/blocklist', checkConnection, route('GET /contacts/blocklist', async (req, res) => {
  const blocklist = await getSock(req.connId).fetchBlocklist();
  res.json({ success: true, total: blocklist.length, blocklist });
}));

router.get('/:jid', checkConnection, route('GET /contacts/:jid', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  const contact = getContact(jid, req.connId);
  res.json({ success: true, jid, found: !!contact, contact: contact || { jid } });
}));

router.get('/:jid/profilepic', checkConnection, route('GET /contacts/:jid/profilepic', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  let url = null;
  try { url = await getSock(req.connId).profilePictureUrl(jid, 'image'); } catch { /* none set, or hidden */ }
  res.json({ success: true, jid, profilePicUrl: url });
}));

router.get('/:jid/status', checkConnection, route('GET /contacts/:jid/status', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  const result = await getSock(req.connId).fetchStatus(jid);
  res.json({ success: true, jid, status: result?.status || null, setAt: result?.setAt || null });
}));

// Whether a number is registered on WhatsApp at all, as opposed to /:jid which
// only reflects the local contact store.
router.get('/:jid/exists', checkConnection, route('GET /contacts/:jid/exists', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  const [result] = (await getSock(req.connId).onWhatsApp(jid)) || [];
  res.json({ success: true, jid, registered: !!result?.exists, whatsappJid: result?.jid || null });
}));

router.post('/:jid/block', checkConnection, route('POST /contacts/:jid/block', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  const block = V.bool(V.bodyOf(req).block, 'block', true);
  await getSock(req.connId).updateBlockStatus(jid, block ? 'block' : 'unblock');
  res.json({ success: true, jid, blocked: block });
}));

module.exports = router;
