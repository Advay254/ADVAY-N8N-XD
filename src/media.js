'use strict';

const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs      = require('fs-extra');
const path    = require('path');
const crypto  = require('crypto');
const chalk   = require('chalk');
const setting = require('../setting');

const MEDIA_DIR = path.join(__dirname, '../data/media');

// ─── Maps message type → Baileys download type + default extension ───
const TYPE_INFO = {
  imageMessage:    { dlType: 'image',    ext: '.jpg'  },
  videoMessage:    { dlType: 'video',    ext: '.mp4'  },
  audioMessage:    { dlType: 'audio',    ext: '.ogg'  },
  documentMessage: { dlType: 'document', ext: '.bin'  },
  stickerMessage:  { dlType: 'sticker',  ext: '.webp' },
};

/** Return the first matching media key found in a message content object. */
function getMediaKey(msgContent) {
  for (const key of Object.keys(TYPE_INFO)) {
    if (msgContent[key]) return key;
  }
  return null;
}

/**
 * Download inbound media to disk and return metadata + download URL.
 *
 * Returns null  if the message has no media.
 * Returns an error object if the file exceeds maxMB or download fails.
 *
 * @param {object} message  - Full Baileys message object from messages.upsert
 * @param {number} maxMB    - Reject downloads larger than this (default from setting)
 * @returns {Promise<object|null>}
 */
async function downloadMedia(message, maxMB = setting.MAX_MEDIA_MB) {
  // Unwrap ephemeral / view-once wrappers
  const msgContent =
    message.message?.ephemeralMessage?.message ||
    message.message?.viewOnceMessage?.message  ||
    message.message;

  if (!msgContent) return null;

  const msgKey = getMediaKey(msgContent);
  if (!msgKey) return null;

  const mediaMsg = msgContent[msgKey];
  const { dlType, ext: defaultExt } = TYPE_INFO[msgKey];

  // ── Size check (fileLength may be a Long object in protobuf) ──────
  const rawLen      = mediaMsg.fileLength;
  const fileSizeB   = rawLen
    ? (typeof rawLen === 'object' ? (rawLen.low || 0) : Number(rawLen))
    : 0;
  const maxBytes    = maxMB * 1024 * 1024;

  if (fileSizeB > maxBytes) {
    return {
      skipped:  true,
      reason:   `File too large: ${(fileSizeB / 1024 / 1024).toFixed(1)} MB > ${maxMB} MB limit`,
      mimetype: mediaMsg.mimetype || null,
      fileSize: fileSizeB,
    };
  }

  // ── Download ──────────────────────────────────────────────────────
  try {
    const stream = await downloadContentFromMessage(mediaMsg, dlType);

    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);

    // Derive best extension from mimetype
    let ext = defaultExt;
    if (mediaMsg.mimetype) {
      const rawExt = mediaMsg.mimetype.split(';')[0].trim().split('/')[1];
      if (rawExt) ext = '.' + rawExt.replace('jpeg', 'jpg').replace('octet-stream', 'bin');
    }

    const filename = `${crypto.randomBytes(8).toString('hex')}${ext}`;
    const filepath = path.join(MEDIA_DIR, filename);
    await fs.writeFile(filepath, buffer);

    return {
      type:       dlType,
      mimetype:   mediaMsg.mimetype || 'application/octet-stream',
      filename:   mediaMsg.fileName || filename,
      fileSize:   buffer.length,
      url:        `${setting.BASE_URL}/media/${filename}`,
      // Include base64 only for small images (convenient for n8n HTTP Request node)
      base64:     (dlType === 'image' && buffer.length < 2 * 1024 * 1024)
                    ? buffer.toString('base64')
                    : undefined,
    };
  } catch (err) {
    console.error(chalk.red('Media download error:'), err.message);
    return {
      error:    'Download failed: ' + err.message,
      mimetype: mediaMsg.mimetype || null,
    };
  }
}

// ─── Periodic cleanup of old cached files ────────────────────────────
async function cleanupOldMedia(maxAgeHours = setting.MEDIA_CLEANUP_HOURS) {
  try {
    const files   = await fs.readdir(MEDIA_DIR);
    const now     = Date.now();
    const maxAge  = maxAgeHours * 60 * 60 * 1000;
    let   cleaned = 0;

    for (const file of files) {
      if (file === '.gitkeep') continue;
      const fp    = path.join(MEDIA_DIR, file);
      const stats = await fs.stat(fp);
      if (now - stats.mtimeMs > maxAge) {
        await fs.unlink(fp);
        cleaned++;
      }
    }
    if (cleaned > 0) console.log(`🧹 Cleaned ${cleaned} old media file(s).`);
  } catch (e) {
    console.warn('Media cleanup error:', e.message);
  }
}

// Run cleanup every hour
setInterval(() => cleanupOldMedia(), 60 * 60 * 1000);

module.exports = { downloadMedia, cleanupOldMedia, MEDIA_DIR };
