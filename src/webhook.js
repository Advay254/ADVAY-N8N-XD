'use strict';

const axios   = require('axios');
const chalk   = require('chalk');
const setting = require('../setting');

/**
 * POST a structured webhook payload to the configured n8n URL.
 *
 * Retries up to `setting.WEBHOOK_RETRIES` times with linear back-off
 * (2 s, 4 s, 6 s …).  Failures after all retries are logged but do not
 * crash the process.
 *
 * @param {string} event   - Event name, e.g. 'message.received'
 * @param {object} data    - Arbitrary event payload
 */
async function sendWebhook(event, data) {
  if (!setting.WEBHOOK_URL) return;

  const payload = {
    event,
    timestamp: Date.now(),
    data,
  };

  const maxAttempts = Math.max(1, setting.WEBHOOK_RETRIES);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await axios.post(setting.WEBHOOK_URL, payload, {
        headers: {
          'Content-Type':   'application/json',
          'X-ADVIX-Event':  event,
          'X-API-Key':      setting.API_KEY,
        },
        timeout: 15_000,
      });
      return; // success — stop retrying
    } catch (err) {
      if (attempt === maxAttempts) {
        console.error(
          chalk.red(`❌ Webhook [${event}] failed after ${maxAttempts} attempt(s):`),
          err.message,
        );
      } else {
        // Linear back-off: 2 s, 4 s, 6 s …
        await new Promise(r => setTimeout(r, attempt * 2_000));
      }
    }
  }
}

module.exports = { sendWebhook };
