'use strict';

function normalizeJid(jid) {
  if (!jid) return null;
  jid = String(jid).trim();
  if (jid.includes('@')) return jid;
  return `${jid.replace(/^\+/, '')}@s.whatsapp.net`;
}

function normalizeGroupJid(jid) {
  if (!jid) return null;
  jid = String(jid).trim();
  if (jid.endsWith('@g.us')) return jid;
  return `${jid}@g.us`;
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`].filter(Boolean).join(' ');
}

module.exports = { normalizeJid, normalizeGroupJid, formatUptime };
