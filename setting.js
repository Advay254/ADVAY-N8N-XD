require('dotenv').config();

const setting = {
  // ─── WhatsApp Session ───────────────────────────────────────────────
  // Generate once at: https://starcore-pair.vercel.app
  // Format: advix~<base64_encoded_creds>
  SESSION_ID: process.env.SESSION_ID || '',

  // Your WhatsApp number (digits only, with country code)
  OWNER_NUMBER: process.env.OWNER_NUMBER || '',

  // ─── n8n Integration ────────────────────────────────────────────────
  // All WhatsApp events POST to this URL
  WEBHOOK_URL: process.env.WEBHOOK_URL || '',

  // How many times to retry a failed webhook POST
  WEBHOOK_RETRIES: parseInt(process.env.WEBHOOK_RETRIES || '3', 10),

  // ─── API Security ───────────────────────────────────────────────────
  // n8n sends this in the X-API-Key header for every outbound request
  API_KEY: process.env.API_KEY || 'changeme',

  // ─── Server ─────────────────────────────────────────────────────────
  PORT: parseInt(process.env.PORT || '3000', 10),

  // Public base URL of this service (used to build media download links)
  BASE_URL: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,

  // ─── Media ──────────────────────────────────────────────────────────
  // Maximum media file size in MB (inbound + outbound)
  MAX_MEDIA_MB: parseInt(process.env.MAX_MEDIA_MB || '20', 10),

  // Set to 'false' to skip auto-downloading inbound media
  AUTO_DOWNLOAD_MEDIA: process.env.AUTO_DOWNLOAD_MEDIA !== 'false',

  // Delete cached media files older than this many hours
  MEDIA_CLEANUP_HOURS: parseInt(process.env.MEDIA_CLEANUP_HOURS || '24', 10),

  // ─── Bot identity ───────────────────────────────────────────────────
  BOT_NAME: process.env.BOT_NAME || 'ADVIX-MD',
};

module.exports = setting;
