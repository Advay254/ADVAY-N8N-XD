'use strict';

const axios   = require('axios');
const chalk   = require('chalk');
const setting = require('../setting');

async function sendWebhook(event, data) {
  if (!setting.WEBHOOK_URL) return;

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
