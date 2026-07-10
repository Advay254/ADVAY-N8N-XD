# ADVIX-MD

> WhatsApp ↔ n8n HTTP gateway built on Baileys.  
> One dedicated business number. No database. SESSION_ID-based persistence.

---

## How it works

```
WhatsApp ──► ADVIX-MD (Baileys) ──► POST webhook ──► n8n
              Express REST API ◄── HTTP requests ◄── n8n
```

- **Inbound** — every WhatsApp event fires a `POST` to your `WEBHOOK_URL` with a structured JSON payload.  
- **Outbound** — n8n calls the REST API to send messages, react, manage groups, etc.

---

## Quick start

### 1 — Deploy first, pair second

Deploy the service **without** a `SESSION_ID` set. With no session, the bot
boots straight into pairing mode and serves its own pairing UI at `/pair`.

### 2 — Configure

```bash
cp .env.example .env
# Fill in WEBHOOK_URL, API_KEY, BASE_URL — leave SESSION_ID blank for now
```

### 3 — Run

```bash
npm install
npm start
```

### 4 — Pair on your OWN deployed instance

Open `<BASE_URL>/pair` (e.g. `https://your-service.onrender.com/pair`) —
**not** any third-party pairing site — enter your `API_KEY` when prompted,
then scan the QR or request a pairing code. This talks directly to the
Baileys socket running inside *this* service, so the device link is
registered against the exact instance that will keep the connection alive.

Once connected, the `/pair` page shows a `SESSION_ID` (prefixed `advix~`).
Copy it into your `SESSION_ID` env var and redeploy — every restart after
that reuses `session/creds.json` directly instead of re-pairing.

> ⚠️ **Never generate your SESSION_ID on someone else's pairing site.**
> A session string is a live, working copy of your WhatsApp Web login —
> anyone who has it can read your chats and send messages as you, and a
> session paired on a different server/Baileys instance than the one that
> will actually run frequently fails to stay connected (WhatsApp treats it
> as a suspicious device swap and can log it straight back out). Always
> pair through your own `/pair` endpoint above.

---

## Render deployment

| Field | Value |
|---|---|
| **Build command** | `npm install` |
| **Start command** | `node index.js` |
| **Health check path** | `/health` |
| **Persistent disk** | Mount at `/data` if you want the media cache to survive restarts (optional — $1/mo) |

Set all env variables from `.env.example` in the Render dashboard.

---

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `SESSION_ID` | ✅ | `advix~<base64>` from pairing site |
| `WEBHOOK_URL` | ✅ | n8n webhook URL (all events POST here) |
| `API_KEY` | ✅ | Secret key — send as `X-API-Key` header |
| `BASE_URL` | ✅ | Public URL of this service (for media links) |
| `OWNER_NUMBER` | — | Your number, digits only with country code |
| `PORT` | — | Default `3000` |
| `MAX_MEDIA_MB` | — | Default `20` |
| `AUTO_DOWNLOAD_MEDIA` | — | Default `true`. Set `false` to skip |
| `WEBHOOK_RETRIES` | — | Default `3` |
| `MEDIA_CLEANUP_HOURS` | — | Default `24` |

---

## Authentication

Every protected endpoint requires:

```
X-API-Key: <your API_KEY>
```

`GET /health` is public (no key needed).

---

## Webhook payload

Every WhatsApp event sends:

```json
{
  "event": "message.received",
  "timestamp": 1718000000000,
  "data": { ... }
}
```

### Events

| Event | Trigger |
|---|---|
| `message.received` | New inbound message (text, media, etc.) |
| `message.reaction` | Reaction added or removed |
| `message.deleted` | Message deleted |
| `message.edited` | Message edited |
| `status.received` | Someone posted a status / story |
| `group.participants.update` | Member added / removed / promoted / demoted |
| `group.updated` | Group name, description or settings changed |
| `call.received` | Incoming voice or video call |
| `contact.updated` | Contact name or pushname changed |
| `presence.update` | Online / typing / offline presence |

### message.received payload

```json
{
  "chatId":          "2637XXXXXXXX@s.whatsapp.net",
  "messageId":       "ABCDEF123456",
  "fromMe":          false,
  "sender":          "2637XXXXXXXX@s.whatsapp.net",
  "senderPhone":     "2637XXXXXXXX",
  "pushName":        "John",
  "isGroup":         false,
  "timestamp":       1718000000000,
  "type":            "text",
  "text":            "Hello!",
  "quotedMessageId": null,
  "mentions":        [],
  "media":           null
}
```

When `type` is `image`, `video`, `audio`, `document` or `sticker`, `media` contains:

```json
{
  "type":     "image",
  "mimetype": "image/jpeg",
  "filename": "photo.jpg",
  "fileSize": 204800,
  "url":      "https://your-service.onrender.com/media/abc123.jpg",
  "base64":   "<only present for images under 2 MB>"
}
```

---

## REST API reference

### Send

| Method | Endpoint | Body fields |
|---|---|---|
| POST | `/send/text` | `to`, `text`, `quotedMessageId?` |
| POST | `/send/image` | `to`, `file` or `url`, `caption?`, `quotedMessageId?` |
| POST | `/send/video` | `to`, `file` or `url`, `caption?`, `quotedMessageId?` |
| POST | `/send/audio` | `to`, `file` or `url`, `ptt?`, `quotedMessageId?` |
| POST | `/send/document` | `to`, `file` or `url`, `filename?`, `mimetype?`, `caption?`, `quotedMessageId?` |
| POST | `/send/reaction` | `to`, `messageId`, `emoji` (empty string removes) |
| POST | `/send/location` | `to`, `latitude`, `longitude`, `name?`, `address?` |
| POST | `/send/contact` | `to`, `contactName`, `contactPhone` |
| POST | `/send/poll` | `to`, `question`, `options` (array 2–12), `multiSelect?` |
| POST | `/send/typing` | `to`, `duration?` (ms, max 10000) |
| POST | `/send/read` | `chatId`, `messageId`, `participant?` |

**Media** can be sent two ways:
- **File upload** — `Content-Type: multipart/form-data` with a `file` field
- **URL** — `Content-Type: application/json` with a `url` field

### Chats

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/chats` | `?limit=50&offset=0` |
| GET | `/chats/:chatId` | Single chat from local store |
| GET | `/chats/:chatId/messages` | `?limit=20` (last N from memory store) |
| POST | `/chats/:chatId/read` | Body: `{ messageId }` |
| PUT | `/chats/:chatId/archive` | Body: `{ archive: true }` |
| PUT | `/chats/:chatId/mute` | Body: `{ mute: true, muteEndTime? }` |
| PUT | `/chats/:chatId/pin` | Body: `{ pin: true }` |
| DELETE | `/chats/:chatId` | Delete chat |

### Contacts

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/contacts` | `?limit=100&offset=0&search=name` |
| GET | `/contacts/blocklist` | All blocked numbers |
| GET | `/contacts/:jid` | Single contact from store |
| GET | `/contacts/:jid/profilepic` | Returns `{ profilePicUrl }` |
| GET | `/contacts/:jid/status` | WhatsApp "About" text |
| POST | `/contacts/:jid/block` | Body: `{ block: true }` |

### Groups

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/groups` | Body: `{ subject, participants: ["jid",...] }` |
| GET | `/groups/:groupId` | Full group metadata |
| PUT | `/groups/:groupId/subject` | Body: `{ subject }` |
| PUT | `/groups/:groupId/description` | Body: `{ description }` |
| POST | `/groups/:groupId/participants` | Body: `{ participants, action: "add"\|"remove"\|"promote"\|"demote" }` |
| GET | `/groups/:groupId/invite` | Returns invite link |
| DELETE | `/groups/:groupId/invite` | Revokes invite link |
| PUT | `/groups/:groupId/settings` | `{ setting: "announcement"\|"not_announcement"\|"locked"\|"unlocked" }` |
| DELETE | `/groups/:groupId/leave` | Leave the group |

### Status (Stories)

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/status/text` | Body: `{ text, backgroundColor?, font? }` |
| POST | `/status/image` | `file` (multipart) or `url` + optional `caption` |
| POST | `/status/video` | `file` (multipart) or `url` + optional `caption` |
| POST | `/status/react` | Body: `{ statusOwnerJid, messageId, emoji }` |
| POST | `/status/like` | Body: `{ statusOwnerJid, messageId }` — sends ❤️ |
| POST | `/status/reply` | Body: `{ statusOwnerJid, messageId, text }` |

> **Repost** — Not a native WhatsApp API. Download the status media via its `url`  
> from the `status.received` webhook, then re-post with `/status/image` or `/status/video`.

### Session & health

| Method | Endpoint | Auth | Notes |
|---|---|---|---|
| GET | `/health` | None | Uptime, connection status |
| GET | `/session` | ✅ | Full session + memory info |
| POST | `/session/logout` | ✅ | Logout + wipe session files |
| POST | `/session/save` | ✅ | Flush store to disk |

---

## n8n integration examples

### Example 1 — Auto-reply when someone texts "invoice"

```
Webhook Trigger  ← ADVIX-MD posts here
  └─ IF  data.text  contains  "invoice"
       └─ HTTP Request
            POST  https://your-service.onrender.com/send/text
            Header:  X-API-Key: <your key>
            Body:    { "to": "{{ $json.data.chatId }}",
                       "text": "Hi! Your invoice is ready." }
```

### Example 2 — Send a PDF document

```json
POST /send/document
{
  "to": "2637XXXXXXXX@s.whatsapp.net",
  "url": "https://yoursite.com/invoice-001.pdf",
  "filename": "Invoice-001.pdf",
  "mimetype": "application/pdf",
  "caption": "Your invoice for March"
}
```

### Example 3 — React to a message

```json
POST /send/reaction
{
  "to": "2637XXXXXXXX@s.whatsapp.net",
  "messageId": "ABCDEF123456",
  "emoji": "👍"
}
```

### Example 4 — Send a voice note

```
POST /send/audio   (multipart/form-data)
  file:  <audio file>
  to:    2637XXXXXXXX@s.whatsapp.net
  ptt:   true
```

### Example 5 — Post a text status

```json
POST /status/text
{
  "text": "Closed for the public holiday. Back on Monday!",
  "backgroundColor": "#128C7E"
}
```

---

## JID format reference

| Type | Format |
|---|---|
| Individual | `2637XXXXXXXX@s.whatsapp.net` |
| Group | `XXXXXXXXXX-XXXXXXXXXX@g.us` |
| Status broadcast | `status@broadcast` (handled internally) |

The API accepts bare numbers too — `2637XXXXXXXX` — and normalises them automatically.
