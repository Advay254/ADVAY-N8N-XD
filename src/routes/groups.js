'use strict';

// Mounted at /groups (API key) and /sessions/:name/groups (dashboard).
const router = require('express').Router({ mergeParams: true });
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { route }            = require('../http');
const V                    = require('../validate');

const participantList = (v) => V.array(v, 'participants', { min: 1, max: 256, item: (p, n) => V.jid(p, n) });

router.post('/', checkConnection, route('POST /groups', async (req, res) => {
  const b = V.bodyOf(req);
  const subject = V.line(b.subject, 'subject', { max: 100 });
  const participants = participantList(b.participants);
  const group = await getSock(req.connId).groupCreate(subject, participants);
  res.json({ success: true, groupId: group.id, subject: group.subject, participants });
}));

router.get('/:groupId', checkConnection, route('GET /groups/:groupId', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const meta = await getSock(req.connId).groupMetadata(jid);
  res.json({ success: true, group: meta });
}));

router.put('/:groupId/subject', checkConnection, route('PUT /groups/:groupId/subject', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const subject = V.line(V.bodyOf(req).subject, 'subject', { max: 100 });
  await getSock(req.connId).groupUpdateSubject(jid, subject);
  res.json({ success: true, groupId: jid, subject });
}));

router.put('/:groupId/description', checkConnection, route('PUT /groups/:groupId/description', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const description = V.text(V.bodyOf(req).description, 'description', { max: 2048 });
  await getSock(req.connId).groupUpdateDescription(jid, description);
  res.json({ success: true, groupId: jid, description });
}));

router.post('/:groupId/participants', checkConnection, route('POST /groups/:groupId/participants', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const b = V.bodyOf(req);
  const participants = participantList(b.participants);
  const action = V.oneOf(b.action, 'action', ['add', 'remove', 'promote', 'demote']);
  const result = await getSock(req.connId).groupParticipantsUpdate(jid, participants, action);
  res.json({ success: true, groupId: jid, action, result });
}));

router.get('/:groupId/invite', checkConnection, route('GET /groups/:groupId/invite', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const code = await getSock(req.connId).groupInviteCode(jid);
  res.json({ success: true, groupId: jid, inviteCode: code, inviteLink: `https://chat.whatsapp.com/${code}` });
}));

router.delete('/:groupId/invite', checkConnection, route('DELETE /groups/:groupId/invite', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  await getSock(req.connId).groupRevokeInvite(jid);
  res.json({ success: true, groupId: jid, message: 'Invite link revoked.' });
}));

router.put('/:groupId/settings', checkConnection, route('PUT /groups/:groupId/settings', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const gs = V.oneOf(V.bodyOf(req).setting, 'setting', ['announcement', 'not_announcement', 'locked', 'unlocked']);
  await getSock(req.connId).groupSettingUpdate(jid, gs);
  res.json({ success: true, groupId: jid, setting: gs });
}));

router.delete('/:groupId/leave', checkConnection, route('DELETE /groups/:groupId/leave', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  await getSock(req.connId).groupLeave(jid);
  res.json({ success: true, message: `Left group ${jid}.` });
}));

module.exports = router;
