'use strict';

/**
 * Normalise a WhatsApp JID.
 * - If it already contains '@', return as-is.
 * - Otherwise append '@s.whatsapp.net' (individual number).
 */
function normalizeJid(jid) {
  if (!jid) return null;
  jid = String(jid).trim();
  if (jid.includes('@')) return jid;
  // Strip any leading + sign people might include
  return `${jid.replace(/^\+/, '')}@s.whatsapp.net`;
}

/**
 * Normalise a group JID to end with @g.us.
 */
function normalizeGroupJid(jid) {
  if (!jid) return null;
  jid = String(jid).trim();
  if (jid.endsWith('@g.us')) return jid;
  return `${jid}@g.us`;
}

/**
 * Format seconds into a human-readable uptime string.
 * e.g. 90061 → "1d 1h 1m 1s"
 */
function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`]
    .filter(Boolean)
    .join(' ');
}

module.exports = { normalizeJid, normalizeGroupJid, formatUptime };
