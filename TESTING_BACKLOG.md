# ADVIX-MD — Testing Backlog

Running log of things discovered while testing that are worth patching once
testing wraps up.

---

## 1. `getMessageType()` misreports type on protocol/housekeeping messages

**Where:** `src/handler.js`

**What we saw:** A real image status came through with `"type": "senderKeyDistributionMessage"` instead of `"image"`. This happens when a Signal-protocol key-distribution message (encryption housekeeping, not real content) arrives in the same batch as the actual status. `getMessageType()` picks up the wrong key from the message object.

**Impact:** `media`/`text` extraction still worked correctly (different code path) — only the `type` field itself is unreliable in this specific collision case. Anything branching in n8n on `data.type` for media statuses should currently prefer checking `data.media?.type` instead.

**Fix direction:** Harden `getMessageType()` to skip known protocol/housekeeping keys (`senderKeyDistributionMessage`, etc.) and find the real content key instead.

**Status:** Not yet fixed.

---

## 2. Status-deletion events don't say *which* status was deleted

**Where:** `src/handler.js` → `handleStatus()`

**What we saw:** When a status is deleted, `status.received` fires with `"type": "protocol"` — correct, that's a real revoke notification. But `messageId` in that payload is the ID of the revoke notification itself, not the ID of the original status being deleted. Baileys carries a nested reference (`msgContent.protocolMessage.key.id`) to the original message, but `handleStatus()` never extracts it.

**Impact:** A `type: "protocol"` event tells you "something was deleted" (confirmed: this fires only for explicit deletes, never for a status simply expiring after 24h — expiry is passive and produces no event at all) but not "which one" — not useful for correlating against anything you tracked earlier.

**Fix direction:** Extract `msgContent.protocolMessage?.key?.id` and add it to the payload as `deletedMessageId`, only present when `type === "protocol"`.

**Status:** Not yet fixed.

---

## 3. Multi-session support — DONE, first pass

Full WAHA-style multi-account support shipped: `wa_sessions` registry table,
per-session Baileys credentials (`wa_auth_state` composite key), per-session
webhook URLs, session-scoped routes mirroring every existing endpoint under
`/sessions/:name/...`, dashboard Sessions tab (list, add, pair, edit
webhook, delete). Max 3 sessions total (default counts as one slot),
`DATABASE_URL` required the moment a 2nd session is added, each session
gets its own distinct webhook destination, `session` field included on
every webhook payload regardless for debugging clarity.

**Two real bugs found and fixed along the way, not just the planned work:**

- `ensureConnecting()`'s wipe-before-repair logic used to run
  `DELETE FROM wa_auth_state` with no session scoping — re-pairing *any*
  session would have wiped *every* session's credentials. Fixed to scope
  by `session_name`.
- Same bug, second location: `/session/logout` had the identical
  unscoped wipe. Fixed the same way.
- `GET /pair/session` (SESSION_ID export) only ever read from the
  filesystem — exporting a SESSION_ID for a DB-backed connection silently
  failed the whole time DB-backed sessions have existed, regardless of
  multi-session. Fixed to check the DB first when `DATABASE_URL` is set.
- The chat/contact/message store (`store.js`) was a single global cache
  keyed only by JID — two sessions sharing a common contact would have
  collided. Rekeyed everything by `sessionName::jid` internally.

**Deliberately deferred, not built yet:**

- A "logout but keep the registry row" option for named sessions (right
  now, removing a session's connection means fully deleting it via
  `DELETE /sessions/:name` and re-adding it to re-pair — functional, just
  a bit clunkier than a dedicated re-pair-without-losing-the-webhook-URL
  flow would be).
- README's REST API reference doesn't document the new `/sessions/:name/...`
  mirror routes yet — needs a pass once this is confirmed working.

---

## 4. Pre-production checklist (not bugs — just don't forget)

- **Rotate `API_KEY`** (currently still the test value `churchill`, pasted in this chat multiple times) before going live.
