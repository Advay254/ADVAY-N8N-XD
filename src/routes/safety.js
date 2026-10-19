'use strict';

// Mounted at /safety and /activity (API key) and under /sessions/:name/ for
// the dashboard login.
//
//   GET /safety                 today's usage against the limits, warm-up stage,
//                               health rating with a plain sentence, pause end
//   GET /safety/limits          the real constants: ceilings and warm-up schedule
//   GET /safety/classify/:jid   how the engine sees a number: cold outreach, reply or known
//   GET /safety/queue/:queueId  state of a queued or recently finished action
//   GET /activity               recent events for this connection, newest first
const router   = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const safety   = require('../safety');
const store    = require('../store');
const { getConnectionStatus } = require('../connection');
const V        = require('../validate');
const resend   = require('../resend');

router.get('/', route('GET /safety', async (req, res) => {
  const { status } = getConnectionStatus(req.connId);
  res.json({
    success: true,
    connection: { id: req.connection.id, name: req.connection.name, status },
    ...safety.describe(req.connId),
    // Retry requests received from recipients and the ones that could not be answered, last 25 hours.
    retries: resend.describe(req.connId),
  });
}));

router.get('/limits', route('GET /safety/limits', async (req, res) => {
  res.json({ success: true, ...safety.describeConstants() });
}));

// How the engine sees one number right now: cold outreach, reply or known.
router.get('/classify/:jid', route('GET /safety/classify/:jid', async (req, res) => {
  const jid = V.jid(req.params.jid, 'jid');
  res.json({ success: true, ...safety.explain(req.connId, jid) });
}));

router.get('/queue/:queueId', route('GET /safety/queue/:queueId', async (req, res) => {
  const id = V.line(req.params.queueId, 'queueId', { max: 64 });
  const job = safety.getJob(req.connId, id);
  if (!job) return res.status(404).json({ success: false, error: 'No queued or recent action with that id.' });
  res.json({ success: true, ...job });
}));

const activityRouter = require('express').Router({ mergeParams: true });
activityRouter.get('/', route('GET /activity', async (req, res) => {
  const limit = V.int(req.query.limit, 'limit', { min: 1, max: 300, def: 50 });
  const items = store.listActivity(req.connId, limit);
  res.json({ success: true, returned: items.length, activity: items });
}));

module.exports = router;
module.exports.activityRouter = activityRouter;
