'use strict';

const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs     = require('fs-extra');
const path   = require('path');
const crypto = require('crypto');
const setting = require('../setting');
const log     = require('./log');

const MEDIA_DIR  = path.join(__dirname, '../data/media');
const TYPE_INFO  = {
  imageMessage:    { dlType: 'image',    ext: '.jpg'  },
  videoMessage:    { dlType: 'video',    ext: '.mp4'  },
  audioMessage:    { dlType: 'audio',    ext: '.ogg'  },
  documentMessage: { dlType: 'document', ext: '.bin'  },
  stickerMessage:  { dlType: 'sticker',  ext: '.webp' },
};

function getMediaKey(msgContent) {
  for (const key of Object.keys(TYPE_INFO)) { if (msgContent[key]) return key; }
  return null;
}

async function downloadMedia(message, maxMB = setting.MAX_MEDIA_MB) {
  const msgContent =
    message.message?.ephemeralMessage?.message ||
    message.message?.viewOnceMessage?.message  ||
    message.message;
  if (!msgContent) return null;

  const msgKey = getMediaKey(msgContent);
  if (!msgKey) return null;

  const mediaMsg = msgContent[msgKey];
  const { dlType, ext: defaultExt } = TYPE_INFO[msgKey];

  const rawLen    = mediaMsg.fileLength;
  const fileSizeB = rawLen ? (typeof rawLen === 'object' ? (rawLen.low || 0) : Number(rawLen)) : 0;
  const maxBytes  = maxMB * 1024 * 1024;

  if (fileSizeB > maxBytes) {
    return { skipped: true, reason: `File too large: ${(fileSizeB/1024/1024).toFixed(1)} MB > ${maxMB} MB limit`, mimetype: mediaMsg.mimetype || null, fileSize: fileSizeB };
  }

  try {
    const stream = await downloadContentFromMessage(mediaMsg, dlType);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);

    let ext = defaultExt;
    if (mediaMsg.mimetype) {
      const rawExt = mediaMsg.mimetype.split(';')[0].trim().split('/')[1];
      if (rawExt) ext = '.' + rawExt.replace('jpeg','jpg').replace('octet-stream','bin');
    }

    const filename = `${crypto.randomBytes(8).toString('hex')}${ext}`;
    await fs.writeFile(path.join(MEDIA_DIR, filename), buffer);

    return {
      type: dlType, mimetype: mediaMsg.mimetype || 'application/octet-stream',
      filename: mediaMsg.fileName || filename, fileSize: buffer.length,
      url: `${setting.BASE_URL}/media/${filename}`,
      base64: (dlType === 'image' && buffer.length < 2*1024*1024) ? buffer.toString('base64') : undefined,
    };
  } catch (err) {
    log.warn('Media download failed', { message: err.message });
    return { error: 'Download failed: ' + err.message, mimetype: mediaMsg.mimetype || null };
  }
}

async function cleanupOldMedia(maxAgeHours = setting.MEDIA_CLEANUP_HOURS) {
  try {
    const files = await fs.readdir(MEDIA_DIR);
    const now   = Date.now();
    let cleaned = 0;
    for (const file of files) {
      if (file === '.gitkeep') continue;
      const fp    = path.join(MEDIA_DIR, file);
      const stats = await fs.stat(fp);
      if (now - stats.mtimeMs > maxAgeHours * 60 * 60 * 1000) { await fs.unlink(fp); cleaned++; }
    }
    if (cleaned > 0) log.info(`Cleaned ${cleaned} old media file(s).`);
  } catch (e) { log.warn('Media cleanup error', { message: e.message }); }
}

const cleanupTimer = setInterval(() => cleanupOldMedia(), 60 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

module.exports = { downloadMedia, cleanupOldMedia, MEDIA_DIR };
