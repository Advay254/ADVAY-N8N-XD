'use strict';

// Message batching (v1.5.1), wired to the gateway. The rules live in core.js.
//
// When batching is on for a connection, incoming text messages from the same
// person in a direct chat are held for a short moment and delivered to the
// webhook as ONE message.received event with all the texts combined and a
// `batch` object. It is off by default for every connection.
//
// Only the webhook event is delayed. The safety engine's inbound bookkeeping
// and the message store still happen at once for every message, and replies are
// never delayed.

const store         = require('../store');
const webhook       = require('../webhook');
const connectionsDb = require('../db/connections');
const S             = require('./settings');
const { createBatcher } = require('./core');

const settingsOf = (connId) => {
  const r = connectionsDb.peek(connId);
  return (r && r.batching) || S.defaults();
};

const batcher = createBatcher({
  settingsOf,
  deliver(connId, data, meta) {
    // Sent through the normal webhook queue: event toggles, signing, retry window and delivery log all apply.
    webhook.enqueue(connId, 'message.received', data);
    if (webhook.isEventEnabled(connId, 'message.received')) {
      store.addActivity(connId, 'batch.delivered', { messages: meta.count, waitedMs: meta.waitedMs, reason: meta.reason });
    }
  },
});

function isOn(connId) { return settingsOf(connId).enabled === true; }

// Saves new settings. The in-memory row is updated at once. Switching batching
// off delivers whatever is pending immediately.
async function updateSettings(connRow, V, body) {
  const next = S.validateUpdate(V, body, connRow.batching);
  const saved = await connectionsDb.updateBatching(connRow.id, next);
  if (!saved.enabled) batcher.flushConnection(connRow.id, 'settings off');
  return saved;
}

module.exports = {
  isOn, updateSettings, settingsOf,
  add: batcher.add,
  flushChat: batcher.flushChat,
  flushConnection: batcher.flushConnection,
  flushAll: batcher.flushAll,
  // Discards the pending batch of one chat without delivering it. Not used yet; a later feature calls it.
  discardChat: batcher.discardChat,
  drop: batcher.drop,
  onDeleted: batcher.onDeleted,
  onEdited: batcher.onEdited,
  sweep: batcher.sweep,
  pending: batcher.pending,
  pendingChats: batcher.pendingChats,
};
