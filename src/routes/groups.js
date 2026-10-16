'use strict';

// Mounted at /groups (API key) and /sessions/:name/groups (dashboard).
const router = require('express').Router({ mergeParams: true });
const { getSock }          = require('../connection');
const { checkConnection }  = require('../middleware');
const { route }            = require('../http');
const safety               = require('../safety');
const { dispatch }         = require('../safety/dispatch');
const { GROUPS_CACHE_MS }  = require('../safety/constants');
const V                    = require('../validate');
const jids                 = require('../jids');

// Group creation and participant changes are limited per day by the safety
// engine; looking groups up counts as a lookup. Other group changes (name,
// description, settings, invite link, leaving) are not limited but are blocked
// during a protected pause.
const groupsCache = new Map(); // connection id -> { at, groups }

const participantList = (v) => V.array(v, 'participants', { min: 1, max: 256, item: (p, n) => V.jid(p, n) });

// GET /groups: the groups this connection belongs to. Cached for a few
// minutes; a refresh counts as one lookup. ?refresh=1 forces a refresh.
router.get('/', checkConnection, route('GET /groups', async (req, res) => {
  const force = req.query.refresh === '1' || req.query.refresh === 'true';
  const hit = groupsCache.get(req.connId);
  if (hit && !force && Date.now() - hit.at < GROUPS_CACHE_MS) {
    return res.json({ success: true, cached: true, cachedAt: new Date(hit.at).toISOString(), total: hit.groups.length, groups: hit.groups });
  }
  await dispatch(req, res, {
    action: 'lookup',
    run: async (sock) => {
      const all = await sock.groupFetchAllParticipating();
      // The connection's own role in each group (admin, superadmin or member).
      const me = new Set([sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean).map(jids.bare));
      const roleOf = (g) => {
        const p = (g.participants || []).find(x => [x.id, x.lid, x.phoneNumber].filter(Boolean).some(j => me.has(jids.bare(j))));
        return p ? (p.admin || 'member') : 'member';
      };
      const groups = Object.values(all || {}).map(g => ({
        id: g.id, subject: g.subject || '', owner: g.owner || null,
        creation: g.creation || null, size: Array.isArray(g.participants) ? g.participants.length : (g.size || null),
        announce: !!g.announce, restrict: !!g.restrict, role: roleOf(g),
      }));
      groupsCache.set(req.connId, { at: Date.now(), groups });
      return groups;
    },
  }, (groups) => ({ cached: false, total: groups.length, groups }));
}));

router.post('/', checkConnection, route('POST /groups', async (req, res) => {
  const b = V.bodyOf(req);
  const subject = V.line(b.subject, 'subject', { max: 100 });
  const participants = participantList(b.participants);
  await dispatch(req, res, {
    action: 'groupCreate',
    run: async (sock) => {
      const group = await sock.groupCreate(subject, participants);
      groupsCache.delete(req.connId);
      return group;
    },
  }, (group) => ({ groupId: group.id, subject: group.subject, participants }));
}));

router.get('/:groupId', checkConnection, route('GET /groups/:groupId', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  await dispatch(req, res, {
    action: 'lookup',
    run: (sock) => sock.groupMetadata(jid),
  }, (meta) => ({ group: meta }));
}));

router.put('/:groupId/subject', checkConnection, route('PUT /groups/:groupId/subject', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const subject = V.line(V.bodyOf(req).subject, 'subject', { max: 100 });
  safety.guard(req.connId);
  await getSock(req.connId).groupUpdateSubject(jid, subject);
  res.json({ success: true, groupId: jid, subject });
}));

router.put('/:groupId/description', checkConnection, route('PUT /groups/:groupId/description', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const description = V.text(V.bodyOf(req).description, 'description', { max: 2048 });
  safety.guard(req.connId);
  await getSock(req.connId).groupUpdateDescription(jid, description);
  res.json({ success: true, groupId: jid, description });
}));

router.post('/:groupId/participants', checkConnection, route('POST /groups/:groupId/participants', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const b = V.bodyOf(req);
  const participants = participantList(b.participants);
  const action = V.oneOf(b.action, 'action', ['add', 'remove', 'promote', 'demote']);
  const shape = (result) => ({ groupId: jid, action, result });
  const run = (sock) => sock.groupParticipantsUpdate(jid, participants, action);
  if (action === 'add' || action === 'remove') {
    // Every participant counts against the daily limit.
    return dispatch(req, res, { action: action === 'add' ? 'groupAdd' : 'groupRemove', n: participants.length, run }, shape);
  }
  safety.guard(req.connId);
  const result = await run(getSock(req.connId));
  res.json({ success: true, ...shape(result) });
}));

router.get('/:groupId/invite', checkConnection, route('GET /groups/:groupId/invite', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  safety.guard(req.connId);
  const code = await getSock(req.connId).groupInviteCode(jid);
  res.json({ success: true, groupId: jid, inviteCode: code, inviteLink: `https://chat.whatsapp.com/${code}` });
}));

router.delete('/:groupId/invite', checkConnection, route('DELETE /groups/:groupId/invite', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  safety.guard(req.connId);
  await getSock(req.connId).groupRevokeInvite(jid);
  res.json({ success: true, groupId: jid, message: 'Invite link revoked.' });
}));

router.put('/:groupId/settings', checkConnection, route('PUT /groups/:groupId/settings', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  const gs = V.oneOf(V.bodyOf(req).setting, 'setting', ['announcement', 'not_announcement', 'locked', 'unlocked']);
  safety.guard(req.connId);
  await getSock(req.connId).groupSettingUpdate(jid, gs);
  res.json({ success: true, groupId: jid, setting: gs });
}));

router.delete('/:groupId/leave', checkConnection, route('DELETE /groups/:groupId/leave', async (req, res) => {
  const jid = V.groupId(req.params.groupId);
  safety.guard(req.connId);
  await getSock(req.connId).groupLeave(jid);
  res.json({ success: true, message: `Left group ${jid}.` });
}));

// Hourly sweep (src/retention.js): cached group lists live a few minutes.
router.sweep = (now = Date.now()) => {
  let n = 0;
  for (const [id, e] of groupsCache) if (now - e.at >= GROUPS_CACHE_MS) { groupsCache.delete(id); n++; }
  return n;
};

module.exports = router;
