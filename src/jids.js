'use strict';

// Small helpers for WhatsApp identifiers. Newer WhatsApp versions can address
// a person by a "lid" identifier instead of their phone number; these helpers
// keep both forms usable.

const PN_SUFFIX  = '@s.whatsapp.net';
const LID_SUFFIX = '@lid';

// Removes the device part: "2547...:12@s.whatsapp.net" -> "2547...@s.whatsapp.net".
function bare(jid) {
  if (typeof jid !== 'string') return '';
  const at = jid.indexOf('@');
  if (at === -1) return jid;
  const user = jid.slice(0, at).split(':')[0];
  return `${user}${jid.slice(at)}`;
}

const isPn    = (jid) => typeof jid === 'string' && jid.endsWith(PN_SUFFIX);
const isLid   = (jid) => typeof jid === 'string' && jid.endsWith(LID_SUFFIX);
const isGroup = (jid) => typeof jid === 'string' && jid.endsWith('@g.us');
const isIndividual = (jid) => isPn(jid) || isLid(jid);

function userPart(jid) {
  if (typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0];
}

module.exports = { bare, isPn, isLid, isGroup, isIndividual, userPart, PN_SUFFIX, LID_SUFFIX };
