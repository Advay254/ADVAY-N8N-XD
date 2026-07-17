<div align="center">

# ⚡ ADVIX-MD

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=25D366&center=true&vCenter=true&width=750&lines=WhatsApp+%E2%86%94+n8n+HTTP+Gateway;Built+on+Baileys+%7C+Express+%7C+Node.js;Session-Persistent+%7C+Zero-Maintenance;Deploy+Once%2C+Automate+Forever" alt="WhatsApp to n8n HTTP Gateway" />

<br/>

<img src="https://capsule-render.vercel.app/api?type=venom&height=150&text=One%20Number.%20One%20Gateway.%20Total%20Automation.&fontSize=26&color=0:0f2f1f,100:128C7E&fontColor=ffffff&stroke=25D366" width="100%" alt="" />

<br/>

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-REST%20API-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com)
[![WhatsApp](https://img.shields.io/badge/Baileys-WhatsApp%20Socket-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/WhiskeySockets/Baileys)
[![n8n](https://img.shields.io/badge/n8n-Automation-EA4B71?style=for-the-badge&logo=n8n&logoColor=white)](https://n8n.io)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Optional%20Persistence-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Render](https://img.shields.io/badge/Render-Deploy%20Ready-46E3B7?style=for-the-badge&logo=render&logoColor=white)](https://render.com)

<br/>

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Advay254/ADVAY-N8N-XD)
&nbsp;
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-support%20this%20project-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/advay254)

</div>

---

## 🎯 What this is

> A lean, self-hosted **WhatsApp ↔ n8n HTTP gateway** built directly on Baileys.
> No paid APIs, no third-party middleman services — just your own number,
> your own server, and a REST + webhook interface n8n can drive entirely.

One dedicated WhatsApp number. Every inbound event becomes a webhook call.
Every outbound action is a plain HTTP request. That's the whole contract.

---

## 🧠 How it works

```mermaid
graph LR
    A[WhatsApp] -->|Baileys socket| B(ADVIX-MD)
    B -->|POST webhook| C[n8n Webhook Trigger]
    C -->|HTTP Request| B
    B -->|Baileys socket| A
```

- **Inbound** — every WhatsApp event (`message.received`, `message.status`, `status.received`, calls, presence, group updates...) fires a `POST` to your `WEBHOOK_URL` as structured JSON.
- **Outbound** — n8n calls the REST API to send messages, react, manage groups, post stories, and more.

---

## ✨ Feature highlights

<div align="center">

| 💬 Full message types | 🔔 Real delivery tracking | 📖 Stories (Status) | 🔐 Session survives redeploys |
|:---:|:---:|:---:|:---:|
| Text, image, video, audio (incl. voice notes), documents, location, contacts, polls, reactions, view-once media | `sent` → `delivered` → `read` → `played`, pushed live via webhook — not just "accepted" | View, like, react, reply, and post your own | Optional Postgres-backed session — survives restarts, redeploys, and rebuilds |

</div>

<details open>
<summary><b>📦 Everything the API can do</b></summary>
<br>

- **Send** — text, image, video, audio/voice notes, documents, reactions, locations, contact cards, polls, typing indicators, read receipts
- **View-once media** — `viewOnce` flag on image/video sends for disappearing media
- **Chats** — list, fetch, mute, pin, archive, delete
- **Contacts** — list, fetch, profile picture, About text, block/unblock
- **Groups** — create, rename, describe, add/remove/promote/demote, invite links, settings, leave
- **Status (Stories)** — post text/image/video, view, like, react, reply
- **Session** — health check, live session info, logout, manual store flush

</details>

---

## 🚀 Quick start

### 1 — Deploy first, pair second

Deploy the service **without** a `SESSION_ID` set. With no session, the bot boots straight into pairing mode and serves its own pairing UI at `/pair`.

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

Open `<BASE_URL>/pair` (e.g. `https://your-service.onrender.com/pair`) — **not** any third-party pairing site — enter your `API_KEY` when prompted, then scan the QR or request a pairing code. This talks directly to the Baileys socket running inside *this* service, so the device link is registered against the exact instance that will keep the connection alive.

Once connected, the `/pair` page shows a `SESSION_ID` (prefixed `advix~`). Copy it into your `SESSION_ID` env var and redeploy.

> ⚠️ **Never generate your SESSION_ID on someone else's pairing site.**
> A session string is a live, working copy of your WhatsApp Web login — anyone who has it can read your chats and send messages as you. Always pair through your own `/pair` endpoint above.

### 5 — (Optional) Make the session survive redeploys

By default, sessions live in `session/creds.json` — fine for always-on hosts with a persistent disk, but wiped on every redeploy on platforms with ephemeral storage (like Render's free tier). Set `DATABASE_URL` to any standard Postgres connection string and the bot will:

- Create a `wa_auth_state` table on boot (idempotent — safe on every redeploy)
- Store the live WhatsApp session there instead of on disk
- Reconnect automatically after a restart/rebuild with zero re-pairing

```bash
DATABASE_URL=postgresql://user:password@host:port/dbname?sslmode=require
```

Works with any Postgres provider (Aiven, Supabase, Railway, self-hosted...). This bot does **not** store chat history or memory itself — that's owned entirely by n8n's own **Postgres Chat Memory** / **PGVector Store** nodes, which create their own tables automatically when connected to the same database.

---

## ☁️ Render deployment

| Field | Value |
|---|---|
| **Build command** | `npm install` |
| **Start command** | `node index.js` |
| **Health check path** | `/health` |
| **Persistent disk** | Not required if `DATABASE_URL` is set — otherwise mount one to survive restarts |

Set all env variables from `.env.example` in the Render dashboard.

---

## 🔑 Environment variables

| Variable | Required | Description |
|---|:---:|---|
| `SESSION_ID` | ✅ | `advix~<base64>` from the pairing UI |
| `WEBHOOK_URL` | ✅ | n8n webhook URL (all events POST here) |
| `API_KEY` | ✅ | Secret key — send as `X-API-Key` header |
| `BASE_URL` | ✅ | Public URL of this service (for media links) |
| `DATABASE_URL` | — | Postgres connection string — makes the session survive restarts/redeploys |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | — | Default `false` (correct for most managed Postgres providers' self-signed certs) |
| `OWNER_NUMBER` | — | Your number, digits only with country code |
| `PORT` | — | Default `3000` |
| `MAX_MEDIA_MB` | — | Default `20` |
| `AUTO_DOWNLOAD_MEDIA` | — | Default `true` |
| `WEBHOOK_RETRIES` | — | Default `3` |
| `MEDIA_CLEANUP_HOURS` | — | Default `24` |

---

## 🔐 Authentication

Every protected endpoint requires:

```text
X-API-Key: <your API_KEY>
```

`GET /health` is public (no key needed).

---

## 📡 Webhook payload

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
| `message.status` | Delivery ack changed — `sent` → `delivered` → `read` → `played` |
| `message.reaction` | Reaction added or removed |
| `message.deleted` | Message deleted |
| `message.edited` | Message edited |
| `status.received` | Someone posted a status / story |
| `group.participants.update` | Member added / removed / promoted / demoted |
| `group.updated` | Group name, description or settings changed |
| `call.received` | Incoming voice or video call |
| `contact.updated` | Contact name or pushname changed |
| `presence.update` | Online / typing / offline presence |

### `message.received` payload

```json
{
  "chatId":          "254712345678@s.whatsapp.net",
  "messageId":       "ABCDEF123456",
  "fromMe":          false,
  "sender":          "254712345678@s.whatsapp.net",
  "senderPhone":     "254712345678",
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

### `message.status` payload

```json
{
  "chatId":    "254712345678@s.whatsapp.net",
  "messageId": "ABCDEF123456",
  "status":    "delivered"
}
```

`status` is one of `sent` (single grey tick), `delivered` (double grey tick), `read` (double blue tick), or `played` (voice notes / view-once media opened).

---

## 🧩 REST API reference

### Send

| Method | Endpoint | Body fields |
|---|---|---|
| POST | `/send/text` | `to`, `text`, `quotedMessageId?` |
| POST | `/send/image` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
| POST | `/send/video` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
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
| POST | `/status/view` | Body: `{ messageId, participant }` — marks a story as seen |
| POST | `/status/react` | Body: `{ statusOwnerJid, messageId, emoji }` |
| POST | `/status/like` | Body: `{ statusOwnerJid, messageId }` — sends ❤️ |
| POST | `/status/reply` | Body: `{ statusOwnerJid, messageId, text }` |

> **Repost** — Not a native WhatsApp API. Download the status media via its `url` from the `status.received` webhook, then re-post with `/status/image` or `/status/video`.

### Session & health

| Method | Endpoint | Auth | Notes |
|---|---|:---:|---|
| GET | `/health` | — | Uptime, connection status |
| GET | `/session` | ✅ | Full session + memory info |
| POST | `/session/logout` | ✅ | Logout + wipe session (file or Postgres) |
| POST | `/session/save` | ✅ | Flush store to disk |

---

## 🔗 n8n integration examples

<details>
<summary><b>Example 1 — Auto-reply when someone texts "invoice"</b></summary>
<br>

```text
Webhook Trigger  ← ADVIX-MD posts here
  └─ IF  data.text  contains  "invoice"
       └─ HTTP Request
            POST  https://your-service.onrender.com/send/text
            Header:  X-API-Key: <your key>
            Body:    { "to": "{{ $json.data.chatId }}",
                       "text": "Hi! Your invoice is ready." }
```

</details>

<details>
<summary><b>Example 2 — Send a PDF document</b></summary>
<br>

```json
POST /send/document
{
  "to": "254712345678@s.whatsapp.net",
  "url": "https://yoursite.com/invoice-001.pdf",
  "filename": "Invoice-001.pdf",
  "mimetype": "application/pdf",
  "caption": "Your invoice for March"
}
```

</details>

<details>
<summary><b>Example 3 — Track real delivery status</b></summary>
<br>

```text
Webhook Trigger  ← fires on event: "message.status"
  └─ Switch on data.status
       ├─ "delivered" → mark CRM record as delivered
       ├─ "read"      → stop follow-up reminder sequence
       └─ "played"    → log voice note as heard
```

</details>

<details>
<summary><b>Example 4 — Send a voice note</b></summary>
<br>

```text
POST /send/audio   (multipart/form-data)
  file:  <audio file>
  to:    254712345678@s.whatsapp.net
  ptt:   true
```

</details>

<details>
<summary><b>Example 5 — Post a text status</b></summary>
<br>

```json
POST /status/text
{
  "text": "Closed for the public holiday. Back on Monday!",
  "backgroundColor": "#128C7E"
}
```

</details>

---

## 🧾 JID format reference

| Type | Format |
|---|---|
| Individual | `254712345678@s.whatsapp.net` |
| Group | `XXXXXXXXXX-XXXXXXXXXX@g.us` |
| Status broadcast | `status@broadcast` (handled internally) |

The API accepts bare numbers too — `254712345678` — and normalises them automatically.

### Phone number format — the #1 beginner mistake

Every `to` / `phone` field wants **country code + number, digits only, no `+`, no leading `0`.**

| What you type | Result |
|---|---|
| `254712345678` | ✅ Correct |
| `0712345678` | ❌ Rejected — that's the local dial format, not international |
| `+254712345678` | ❌ Rejected — drop the `+` |
| `254 712 345 678` | ❌ Rejected — no spaces |

The rule, in one line: **take the number as you'd save it in your phone with a country code, then delete the `+`.** If your number normally starts with a `0` when dialing domestically (common in Kenya, the UK, and many other countries), that `0` gets replaced by the country code — it doesn't get kept. So Kenya's `0712345678` becomes `254712345678`, not `2540712345678`.

Send an invalid format and the API returns a clear `400` error explaining the fix, rather than silently failing — see [`normalizeJid`](./src/utils.js) if you want to read the exact logic.

---

## 🧱 Design principles

<div align="center">

| ✅ Simple | ✅ Stateless-first | ✅ Session-durable | ✅ Zero-Cost Friendly |
|:---------:|:-------------------:|:-------------------:|:---------------------:|
| One number, one gateway, no bloat | Runs great with no database at all | Optional Postgres for redeploy-proof sessions | Free-tier hosting friendly (Render, Aiven, Supabase) |

</div>

---

## 🤝 Contributing & Support

<div align="center">

[![GitHub](https://img.shields.io/badge/GitHub-Discussion-181717?style=for-the-badge&logo=github&logoColor=white)](../../discussions)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Connect-0077B5?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/advay-glimmer-571145380)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-support%20this%20project-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/advay254)

**💬 Open a [GitHub Issue](../../issues) or [Discussion](../../discussions) — public conversations help everyone**

</div>

---

<div align="center">

**"Automate the repetitive. Optimize the important. Build what lasts."**

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0f2f1f,100:128C7E&height=110&section=footer" width="100%" alt="" />

</div>
