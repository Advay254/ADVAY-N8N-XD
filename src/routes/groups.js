'use strict';

const router = require('express').Router();
const { getSock }                        = require('../connection');
const { checkConnection }                = require('../middleware');
const { normalizeJid, normalizeGroupJid } = require('../utils');

router.post('/', checkConnection, async (req, res) => {
  try {
    const { subject, participants } = req.body;
    if (!subject || !Array.isArray(participants) || !participants.length)
      return res.status(400).json({ success: false, error: '`subject` and `participants` (array) are required.' });
    const norm  = participants.map(p => normalizeJid(p));
    const group = await getSock().groupCreate(subject, norm);
    res.json({ success: true, groupId: group.id, subject: group.subject, participants: norm });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:groupId', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const meta = await getSock().groupMetadata(jid);
    res.json({ success: true, group: meta });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:groupId/subject', checkConnection, async (req, res) => {
  try {
    const jid     = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { subject } = req.body;
    if (!subject) return res.status(400).json({ success: false, error: '`subject` required.' });
    await getSock().groupUpdateSubject(jid, subject);
    res.json({ success: true, groupId: jid, subject });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:groupId/description', checkConnection, async (req, res) => {
  try {
    const jid             = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { description } = req.body;
    if (!description) return res.status(400).json({ success: false, error: '`description` required.' });
    await getSock().groupUpdateDescription(jid, description);
    res.json({ success: true, groupId: jid, description });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/:groupId/participants', checkConnection, async (req, res) => {
  try {
    const jid                    = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { participants, action } = req.body;
    if (!Array.isArray(participants) || !participants.length)
      return res.status(400).json({ success: false, error: '`participants` array required.' });
    const VALID = ['add','remove','promote','demote'];
    if (!VALID.includes(action))
      return res.status(400).json({ success: false, error: `\`action\` must be one of: ${VALID.join(', ')}.` });
    const norm   = participants.map(p => normalizeJid(p));
    const result = await getSock().groupParticipantsUpdate(jid, norm, action);
    res.json({ success: true, groupId: jid, action, result });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.get('/:groupId/invite', checkConnection, async (req, res) => {
  try {
    const jid  = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const code = await getSock().groupInviteCode(jid);
    res.json({ success: true, groupId: jid, inviteCode: code, inviteLink: `https://chat.whatsapp.com/${code}` });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.delete('/:groupId/invite', checkConnection, async (req, res) => {
  try {
    const jid = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    await getSock().groupRevokeInvite(jid);
    res.json({ success: true, groupId: jid, message: 'Invite link revoked.' });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.put('/:groupId/settings', checkConnection, async (req, res) => {
  try {
    const jid             = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    const { setting: gs } = req.body;
    const VALID = ['announcement','not_announcement','locked','unlocked'];
    if (!VALID.includes(gs))
      return res.status(400).json({ success: false, error: `\`setting\` must be one of: ${VALID.join(', ')}.` });
    await getSock().groupSettingUpdate(jid, gs);
    res.json({ success: true, groupId: jid, setting: gs });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.delete('/:groupId/leave', checkConnection, async (req, res) => {
  try {
    const jid = normalizeGroupJid(decodeURIComponent(req.params.groupId));
    await getSock().groupLeave(jid);
    res.json({ success: true, message: `Left group ${jid}.` });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
