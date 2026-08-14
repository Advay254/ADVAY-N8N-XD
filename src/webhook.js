'use strict';

const axios   = require('axios');
const chalk   = require('chalk');
const setting = require('../setting');
const { isDbEnabled }              = require('./db/pool');
const { DEFAULT_SESSION, getNamedSession } = require('./db/sessions'); // [PATCH]

// [PATCH] Resolves the right destination for a given session: env var for
// "default" (unchanged from before), or this session's own webhook_url
// from the wa_sessions registry for named sessions.
async function resolveWebhookUrl(sessionName) {
  if (sessionName === DEFAULT_SESSION || !isDbEnabled()) return setting.WEBHOOK_URL;
  try {
    const session = await getNamedSession(sessionName);
    return session?.webhook_url || null;
  } catch {
    return null;
  }
}

async function sendWebhook(event, data, sessionName = DEFAULT_SESSION) {
  const url = await resolveWebhookUrl(sessionName);
  if (!url) return;

  // [PATCH] Optional denylist filter — silences specific noisy events (e.g.
  // contact.updated, presence.update) while everything else still comes
  // through by default. Applies per-session, same env var for all sessions.
  if (setting.WEBHOOK_EXCLUDE_EVENTS) {
    const excluded = setting.WEBHOOK_EXCLUDE_EVENTS.split(',').map(e => e.trim()).filter(Boolean);
    if (excluded.includes(event)) return;
  }

  // [PATCH] `session` included on every payload for debugging clarity, even
  // though routing to the right destination already happens by URL alone —
  // useful if you ever point two sessions at the same n8n workflow.
  const payload     = { event, session: sessionName, timestamp: Date.now(), data };
  const maxAttempts = Math.max(1, setting.WEBHOOK_RETRIES);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await axios.post(url, payload, {
        headers: { 'Content-Type': 'application/json', 'X-ADVIX-Event': event, 'X-API-Key': setting.API_KEY },
        timeout: 15_000,
      });
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        console.error(chalk.red(`❌ Webhook [${event}] (session: ${sessionName}) failed after ${maxAttempts} attempt(s):`), err.message);
      } else {
        await new Promise(r => setTimeout(r, attempt * 2_000));
      }
    }
  }
}

module.exports = { sendWebhook };
