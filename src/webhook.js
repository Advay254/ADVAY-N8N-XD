'use strict';

const axios   = require('axios');
const chalk   = require('chalk');
const setting = require('../setting');

async function sendWebhook(event, data) {
  if (!setting.WEBHOOK_URL) return;

  // [PATCH] Optional allowlist filter — lets you silence events you don't
  // use (e.g. contact.updated, presence.update) without touching n8n at all.
  if (setting.WEBHOOK_EVENTS) {
    const allowed = setting.WEBHOOK_EVENTS.split(',').map(e => e.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(event)) return;
  }

  const payload     = { event, timestamp: Date.now(), data };
  const maxAttempts = Math.max(1, setting.WEBHOOK_RETRIES);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await axios.post(setting.WEBHOOK_URL, payload, {
        headers: { 'Content-Type': 'application/json', 'X-ADVIX-Event': event, 'X-API-Key': setting.API_KEY },
        timeout: 15_000,
      });
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        console.error(chalk.red(`❌ Webhook [${event}] failed after ${maxAttempts} attempt(s):`), err.message);
      } else {
        await new Promise(r => setTimeout(r, attempt * 2_000));
      }
    }
  }
}

module.exports = { sendWebhook };
