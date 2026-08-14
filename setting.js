require('dotenv').config();

const setting = {
  // [PATCH] Optional Postgres persistence — leave DATABASE_URL unset to run
  // exactly as before (file-based session, no chat memory).
  DATABASE_URL:                     process.env.DATABASE_URL || '',
  DATABASE_SSL_REJECT_UNAUTHORIZED: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true',
  SESSION_ID:            process.env.SESSION_ID            || '',
  OWNER_NUMBER:          process.env.OWNER_NUMBER          || '',
  WEBHOOK_URL:           process.env.WEBHOOK_URL           || '',
  WEBHOOK_RETRIES:       parseInt(process.env.WEBHOOK_RETRIES    || '3',  10),
  // [PATCH] Optional comma-separated denylist — e.g. "contact.updated,presence.update".
  // Everything is sent by default; listed events are the ones silently dropped.
  WEBHOOK_EXCLUDE_EVENTS: process.env.WEBHOOK_EXCLUDE_EVENTS || '',
  API_KEY:               process.env.API_KEY               || 'changeme',
  PORT:                  parseInt(process.env.PORT          || '3000', 10),
  BASE_URL:              process.env.BASE_URL               || `http://localhost:${process.env.PORT || 3000}`,
  MAX_MEDIA_MB:          parseInt(process.env.MAX_MEDIA_MB  || '20',  10),
  AUTO_DOWNLOAD_MEDIA:   process.env.AUTO_DOWNLOAD_MEDIA   !== 'false',
  MEDIA_CLEANUP_HOURS:   parseInt(process.env.MEDIA_CLEANUP_HOURS || '24', 10),
  BOT_NAME:              process.env.BOT_NAME              || 'ADVIX-MD',
  // [PATCH] Admin dashboard login — separate from API_KEY on purpose, so
  // the credential that can view a live SESSION_ID isn't the same one
  // handed to every n8n workflow that just needs to send messages.
  ADMIN_USERNAME:        process.env.ADMIN_USERNAME         || '',
  ADMIN_PASSWORD:        process.env.ADMIN_PASSWORD         || '',
  // [PATCH] Multi-session cap — "default" counts as one of these slots,
  // so MAX_SESSIONS=3 means default + up to 2 additional named sessions.
  MAX_SESSIONS:          parseInt(process.env.MAX_SESSIONS || '3', 10),
};

module.exports = setting;
