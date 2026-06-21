'use strict';

/**
 * GET  /contacts
 * GET  /contacts/blocklist
 * GET  /contacts/:jid
 * GET  /contacts/:jid/profilepic
 * GET  /contacts/:jid/status
 * POST /contacts/:jid/block
 */

const router = require('express').Router();

const { getSock }         = require('../connection');
const { checkConnection } = require('../middleware');
const { normalizeJid }    = require('../utils');
const { getAllContacts, getContact } = require('../store');

// ─── GET /contacts ────────────────────────────────────────────────────
// Optional ?search= to filter by name/number
router.get('/', checkConnection, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit  || '100', 10), 500);
    const offset = parseInt(req.query.offset || '0', 10);
    const search = req.query.search?.toLowerCase();

    let contacts = getAllContacts();

    if (search) {
      contacts = contacts.filter(c =>
        c.name?.toLowerCase().includes(search)   ||
        c.notify?.toLowerCase().includes(search) ||
        c.jid?.includes(search),
      );
    }

    const slice = contacts.slice(offset, offset + limit);
    res.json({ success: true, total: contacts.length, returned: slice.length, contacts: slice });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /contacts/blocklist ──────────────────────────────────────────
// Must come BEFORE /:jid so Express doesn't treat 'blocklist' as a JID
router.get('/blocklist', checkConnection, async (req, res) => {
  try {
    const blocklist = await getSock().fetchBlocklist();
    res.json({ success: true, total: blocklist.length, blocklist });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /contacts/:jid ───────────────────────────────────────────────
router.get('/:jid', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeJid(decodeURIComponent(req.params.jid));
    const contact = getContact(jid);

    res.json({
      success: true,
      jid,
      found:   !!contact,
      contact: contact || { jid },
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /contacts/:jid/profilepic ────────────────────────────────────
router.get('/:jid/profilepic', checkConnection, async (req, res) => {
  try {
    const jid = normalizeJid(decodeURIComponent(req.params.jid));
    // 'image' = full-size, 'preview' = thumbnail
    const url = await getSock().profilePictureUrl(jid, 'image');
    res.json({ success: true, jid, profilePicUrl: url });
  } catch {
    // Contact has no picture or has privacy enabled — not a server error
    res.json({ success: true, jid: req.params.jid, profilePicUrl: null });
  }
});

// ─── GET /contacts/:jid/status ────────────────────────────────────────
router.get('/:jid/status', checkConnection, async (req, res) => {
  try {
    const jid    = normalizeJid(decodeURIComponent(req.params.jid));
    const result = await getSock().fetchStatus(jid);
    res.json({
      success: true,
      jid,
      status: result?.status  || null,
      setAt:  result?.setAt   || null,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /contacts/:jid/block ────────────────────────────────────────
// body: { block: true|false }  (default true)
router.post('/:jid/block', checkConnection, async (req, res) => {
  try {
    const jid    = normalizeJid(decodeURIComponent(req.params.jid));
    const block  = req.body.block !== false;

    await getSock().updateBlockStatus(jid, block ? 'block' : 'unblock');
    res.json({ success: true, jid, blocked: block });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
