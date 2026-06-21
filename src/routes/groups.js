'use strict';

/**
 * POST   /groups                          Create group
 * GET    /groups/:groupId                 Get metadata
 * PUT    /groups/:groupId/subject         Rename group
 * PUT    /groups/:groupId/description     Update description
 * POST   /groups/:groupId/participants    Add / remove / promote / demote
 * GET    /groups/:groupId/invite          Get invite link
 * DELETE /groups/:groupId/invite          Revoke invite link
 * PUT    /groups/:groupId/settings        Toggle announce / locked
 * DELETE /groups/:groupId/leave           Leave group
 */

const router = require('express').Router();

const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { normalizeJid, normalizeGroupJid } = require('../utils');

// ─── POST /groups ─────────────────────────────────────────────────────
router.post('/', checkConnection, async (req, res) => {
  try {
    const { subject, participants } = req.body;

    if (!subject || !Array.isArray(participants) || participants.length === 0) {
      return res.status(400).json({
        success: false,
        error:   '`subject` (string) and `participants` (non-empty array) are required.',
      });
    }

    const normalized = participants.map(p => normalizeJid(p));
    const group      = await getSock().groupCreate(subject, normalized);

    res.json({
      success:      true,
      groupId:      group.id,
      subject:      group.subject,
      participants: normalized,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /groups/:groupId ─────────────────────────────────────────────
router.get('/:groupId', checkConnection, async (req, res) => {
  try {
    const jid      = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const metadata = await getSock().groupMetadata(jid);
    res.json({ success: true, group: metadata });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /groups/:groupId/subject ─────────────────────────────────────
router.put('/:groupId/subject', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { subject } = req.body;

    if (!subject) {
      return res.status(400).json({ success: false, error: '`subject` is required.' });
    }

    await getSock().groupUpdateSubject(jid, subject);
    res.json({ success: true, groupId: jid, subject });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /groups/:groupId/description ────────────────────────────────
router.put('/:groupId/description', checkConnection, async (req, res) => {
  try {
    const jid             = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { description } = req.body;

    if (!description) {
      return res.status(400).json({ success: false, error: '`description` is required.' });
    }

    await getSock().groupUpdateDescription(jid, description);
    res.json({ success: true, groupId: jid, description });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── POST /groups/:groupId/participants ───────────────────────────────
// action: 'add' | 'remove' | 'promote' | 'demote'
router.post('/:groupId/participants', checkConnection, async (req, res) => {
  try {
    const jid                   = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { participants, action } = req.body;

    if (!Array.isArray(participants) || participants.length === 0) {
      return res.status(400).json({ success: false, error: '`participants` (non-empty array) is required.' });
    }

    const VALID_ACTIONS = ['add', 'remove', 'promote', 'demote'];
    if (!VALID_ACTIONS.includes(action)) {
      return res.status(400).json({
        success: false,
        error:   `\`action\` must be one of: ${VALID_ACTIONS.join(', ')}.`,
      });
    }

    const normalized = participants.map(p => normalizeJid(p));
    const result     = await getSock().groupParticipantsUpdate(jid, normalized, action);

    res.json({ success: true, groupId: jid, action, result });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── GET /groups/:groupId/invite ──────────────────────────────────────
router.get('/:groupId/invite', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const code = await getSock().groupInviteCode(jid);

    res.json({
      success:    true,
      groupId:    jid,
      inviteCode: code,
      inviteLink: `https://chat.whatsapp.com/${code}`,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── DELETE /groups/:groupId/invite ──────────────────────────────────
router.delete('/:groupId/invite', checkConnection, async (req, res) => {
  try {
    const jid = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    await getSock().groupRevokeInvite(jid);
    res.json({ success: true, groupId: jid, message: 'Invite link revoked.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── PUT /groups/:groupId/settings ────────────────────────────────────
// setting: 'announcement'     → only admins can send messages
//          'not_announcement' → everyone can send messages
//          'locked'           → only admins can edit group info
//          'unlocked'         → everyone can edit group info
router.put('/:groupId/settings', checkConnection, async (req, res) => {
  try {
    const jid = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { setting: groupSetting } = req.body;

    const VALID = ['announcement', 'not_announcement', 'locked', 'unlocked'];
    if (!VALID.includes(groupSetting)) {
      return res.status(400).json({
        success: false,
        error:   `\`setting\` must be one of: ${VALID.join(', ')}.`,
      });
    }

    await getSock().groupSettingUpdate(jid, groupSetting);
    res.json({ success: true, groupId: jid, setting: groupSetting });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ─── DELETE /groups/:groupId/leave ────────────────────────────────────
router.delete('/:groupId/leave', checkConnection, async (req, res) => {
  try {
    const jid = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    await getSock().groupLeave(jid);
    res.json({ success: true, message: `Left group ${jid}.` });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
