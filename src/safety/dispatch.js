'use strict';

// Glue between the HTTP routes and the safety engine.
//
//   dispatch()  submits an outbound action, waits up to about 25 seconds, and
//               answers either with the normal success shape, or with 202 and
//               a queue id when the action is still waiting (the outcome then
//               arrives as a send.completed or send.failed webhook event).
//               A refusal (429 with Retry-After, 422 for an unregistered
//               number, 429 during a protected pause) is thrown and rendered
//               by the route wrapper.

const crypto = require('crypto');
const safety = require('./index');

// A short, stable fingerprint of what a message says. Used to spot duplicates.
function fingerprint(...parts) {
  const h = crypto.createHash('sha1');
  for (const p of parts) {
    h.update(Buffer.isBuffer(p) ? p : String(p === undefined || p === null ? '' : p));
    h.update('\u0000');
  }
  return h.digest('hex');
}

const messageId = (result) => ({ messageId: result && result.key ? result.key.id : null });

async function dispatch(req, res, spec, shape) {
  const job = safety.submit(req.connId, spec);
  const out = await safety.waitFor(job);
  if (out.done) {
    return res.json({ success: true, ...(await (shape || messageId)(out.result)) });
  }
  return res.status(202).json({
    success: true,
    queued: true,
    status: 'queued',
    ...safety.queuedInfo(job),
    note: 'The action is queued and will be carried out as soon as the safety limits allow. A send.completed or send.failed webhook event reports the outcome.',
  });
}

module.exports = { dispatch, fingerprint, messageId };
