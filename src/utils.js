'use strict';

/**
 * normalizeJid(jid)
 *
 * WhatsApp JIDs are always <countrycode><nationalnumber>@s.whatsapp.net —
 * digits only, no "+", and critically, NO local trunk prefix (the leading
 * 0 you'd dial domestically in many countries, incl. Kenya's 07.../01...).
 * A number like "0703454155" isn't Kenya's number with the country code
 * missing, it's actively the WRONG digits — the correct form drops that 0
 * and prepends 254: "254703454155".
 *
 * sock.sendMessage() will usually still return success for a
 * syntactically-plausible-but-wrong JID like that, because "sent to
 * WhatsApp's servers" and "delivered to a real account" are different
 * things — delivery confirmation is a separate, asynchronous event, not
 * part of this response. So a malformed number here doesn't fail loudly,
 * it just silently never arrives. Catching the most common mistake (a
 * leading 0, meaning "local format, country code never added") here turns
 * that into an immediate, clear error instead.
 */
function normalizeJid(jid) {
  if (!jid) return null;
  jid = String(jid).trim();
  if (jid.includes('@')) return jid;

  const digits = jid.replace(/^\+/, '').replace(/[\s\-().]/g, '');

  if (!/^\d+$/.test(digits)) {
    throw new Error(`Invalid phone number "${jid}" — digits only (plus an optional leading +).`);
  }
  if (digits.startsWith('0')) {
    throw new Error(
      `"${jid}" looks like a local-format number (leading 0), not international format. ` +
      `Drop the 0 and prepend the country code — e.g. Kenya 0703454155 → 254703454155.`
    );
  }
  if (digits.length < 8 || digits.length > 15) {
    throw new Error(`"${jid}" is ${digits.length} digits — a full international number (country code + national number) is normally 8–15 digits.`);
  }

  return `${digits}@s.whatsapp.net`;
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
