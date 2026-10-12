<div align="center">

# ⚡ ADVIX-MD

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=25D366&center=true&vCenter=true&width=750&lines=WhatsApp+%E2%86%94+n8n+HTTP+Gateway;Built+on+Baileys+%7C+Express+%7C+Node.js;Multi-Account+%7C+Database-Backed;Deploy+Once%2C+Automate+Forever" alt="WhatsApp to n8n HTTP Gateway" />

<br/>

<img src="https://capsule-render.vercel.app/api?type=venom&height=150&text=Many%20Numbers.%20One%20Gateway.%20Total%20Automation.&fontSize=26&color=0:0f2f1f,100:128C7E&fontColor=ffffff&stroke=25D366" width="100%" alt="" />

<br/>

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-REST%20API-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com)
[![WhatsApp](https://img.shields.io/badge/Baileys-WhatsApp%20Socket-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/WhiskeySockets/Baileys)
[![n8n](https://img.shields.io/badge/n8n-Automation-EA4B71?style=for-the-badge&logo=n8n&logoColor=white)](https://n8n.io)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Required-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org)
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

Up to `MAX_CONNECTIONS` WhatsApp numbers (default 3), each a separate **connection** with its own API key, webhook URL, signing secret and settings, all managed from the dashboard. Every inbound event becomes a signed webhook call.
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

- **Inbound** — every WhatsApp event (`message.received`, `message.status`, `status.received`, calls, presence, group updates...) fires a signed `POST` to that connection's webhook URL as structured JSON.
- **Outbound** — n8n calls the REST API to send messages, react, manage groups, post stories, and more.

---

## ✨ Feature highlights

<div align="center">

| 💬 Full message types | 🔔 Real delivery tracking | 📖 Stories (Status) | 🔐 Link survives redeploys |
|:---:|:---:|:---:|:---:|
| Text, image, video, audio (incl. voice notes), documents, location, contacts, polls, reactions, view-once media | `sent` → `delivered` → `read` → `played`, pushed live via webhook — not just "accepted" | View, like, react, reply, and post your own | Credentials are encrypted and stored in Postgres, so a link survives restarts and redeploys |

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
- **Connection** — health check, live connection info, unlink

</details>

---

## Deploy on Render (step by step)

1. **Create a Postgres database** (Supabase or Aiven free tier both work; see [Database setup](#database-setup)) and copy its connection string.
2. **Push this repository to GitHub**, then in Render choose **New > Web Service** and select it.
3. Set **Build command** `npm install`, **Start command** `node index.js`, and **Health check path** `/health`.
4. Add the environment variables from the table below under **Environment**. At minimum: `DATABASE_URL`, `ENCRYPTION_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `BASE_URL`.
5. Deploy. The service starts listening immediately and connects to the database in the background, so the deploy goes green even if the database is slow. If the database cannot be reached, `GET /health` still returns 200 and shows the exact state, and the dashboard shows a red banner with the reason.
6. Open `<BASE_URL>/dashboard` (or `<BASE_URL>/<ADMIN_PATH>/dashboard` if you set [`ADMIN_PATH`](#admin-login-and-optional-admin_path)), sign in, and [add your first connection](#add-and-link-your-first-connection).

No persistent disk is needed. Everything that must survive a redeploy lives in Postgres.

> **Redeploys.** Render runs the old and new instance side by side for a short while. Each connection has a lease in the database, and only the instance holding it runs that WhatsApp socket, so the two never fight over an account. On shutdown the old instance closes sockets without logging out and releases its leases, and the new one takes over within seconds.

---

## Database setup

The tables (`gw_` prefix) are created automatically on boot inside one transaction guarded by a Postgres advisory lock. There is no SQL to run by hand. Old `wa_` tables from earlier versions are ignored.

**TLS** is controlled only by `DATABASE_SSL`. Any `sslmode=` in the connection string is removed, because it would silently override the setting.

### Supabase

Do **not** use the "Direct connection" host (`db.<ref>.supabase.co`): it only works over IPv6 and Render has no IPv6. Use the **pooler** instead:

1. Supabase dashboard > **Connect** > **Session pooler** (port `5432`).
2. Copy that string. The user looks like `postgres.<project-ref>`, and the host like `aws-0-<region>.pooler.supabase.com`.
3. Use it as `DATABASE_URL`, with `DATABASE_SSL=require`.

Use session mode (port 5432), not transaction mode (port 6543).

### Aiven

1. In the Aiven console open your PostgreSQL service and copy the **Service URI**. Use it as `DATABASE_URL`.
2. Download the **CA certificate** from the same page.
3. Set `DATABASE_SSL=verify` and paste the whole certificate into `DATABASE_CA_CERT`. Pasting it with its real line breaks works; so does one line with `\n` between lines, or the base64 of the file.

If you prefer not to verify the certificate, leave `DATABASE_SSL=require` (the default) and skip the CA certificate.

### If it will not connect

The real error code and message are written to the Render logs on every failed attempt (the connection string never is), and the short reason is shown in the dashboard banner and in `GET /health`. Common ones:

| You see | Meaning |
|---|---|
| `ENETUNREACH` or `EADDRNOTAVAIL` | IPv6-only host. On Supabase use the pooler string. |
| `ETIMEDOUT` | Host unreachable or blocked by an IP allow-list. |
| `28P01` | Wrong user or password. |
| `Tenant or user not found` | Supabase pooler user must be `postgres.<project-ref>`. |
| `SELF_SIGNED_CERT_IN_CHAIN` (with `verify`) | Paste the provider CA into `DATABASE_CA_CERT`, or use `require`. |
| `ENCRYPTION_KEY_MISMATCH` | `ENCRYPTION_KEY` differs from the one this database was first used with. |

---

## Environment variables

These are the only variables the app reads.

| Variable | Required | What it does |
|---|:---:|---|
| `DATABASE_URL` | yes | Postgres connection string. |
| `DATABASE_SSL` | no | `require` (default: encrypted, not verified), `verify` (verified, uses `DATABASE_CA_CERT` if set), or `off`. |
| `DATABASE_CA_CERT` | no | Provider CA certificate (PEM) for `DATABASE_SSL=verify`. |
| `ENCRYPTION_KEY` | yes | Encrypts credentials and webhook secrets, and signs the admin login cookie. Refuses to start if missing or weak. **Never change it after first use.** |
| `ADMIN_USERNAME` | yes | Dashboard login. |
| `ADMIN_PASSWORD` | yes | Dashboard login. Use a long one (12 or more characters); a short or weak one only produces a warning in the logs. |
| `ADMIN_PATH` | no | Hides the login page and dashboard under a path of your choice, for example `my-private-area`, giving `<BASE_URL>/my-private-area/login`. Any value is accepted. Leave it empty for the plain `/login` and `/dashboard`. |
| `BASE_URL` | yes | Public URL of this service, used for media links. |
| `MAX_CONNECTIONS` | no | Maximum number of WhatsApp connections. Default `3`. |
| `PORT` | no | Default `3000` (Render sets it for you). |
| `LOG_LEVEL` | no | `warn` (default), `error`, `info` or `debug`. Secrets are never logged. |

### Generating secrets

**`ENCRYPTION_KEY`** (64 hex characters):

- In Render's **Shell** tab: `openssl rand -hex 32`
- Or: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- From a phone browser (no shell needed): open any page, type `javascript:` in the address bar yourself (browsers strip it when pasted), then immediately after it type or paste:

  `void prompt('Copy this',Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''))`

  and press Go. Copy the 64 characters from the box. Alternatively use your password manager's generator set to 40 or more random characters.

Store a copy of the key somewhere safe. If it is lost, existing links cannot be recovered and every connection must be linked again.

**`ADMIN_PASSWORD`**: any long random string, for example `openssl rand -base64 24`.

---

## Add and link your first connection

1. Open `<BASE_URL>/dashboard` (with `ADMIN_PATH` set, `<BASE_URL>/<ADMIN_PATH>/dashboard`) and sign in.
2. Go to the **Connections** tab, enter a **name** (for example `main`) and your n8n **webhook URL**, and press **Add connection**.
3. A card shows the connection's **API key** and **webhook signing secret**. They are shown **once**. Copy both now. (You can issue new ones later with "New API key" and "New signing secret".)
4. Press **Link** on the connection, enter the phone number with country code (digits only), and press **Generate pairing code**.
5. On the phone: WhatsApp > Settings > Linked Devices > Link a Device > **Link with phone number instead**, and enter the code.
6. The page switches to **Connected**. The link is stored encrypted in the database and survives redeploys.
7. Use **Settings** on the connection to choose which events are forwarded (presence and contact updates are off by default), whether inbound media is downloaded, and the **maximum file size** (default 20 MB, never more than 50 MB). That one limit applies to uploads, URL downloads and inbound media for that connection.

To call the API for that connection, send its key: `X-API-Key: <key>`. The key identifies the connection, so paths such as `/send/text` need no connection name.

---

## Admin login and optional `ADMIN_PATH`

- **Credentials** stay the plain `ADMIN_USERNAME` and `ADMIN_PASSWORD` variables. The password is hashed internally (scrypt) at startup and compared in constant time; it is never logged or returned. A wrong user name and a wrong password give the same message.
- **Session length is exactly 6 hours** from the moment of sign-in, per device. Activity does not extend it. After 6 hours (or after logging out) the dashboard sends you to the login page with a short "session ended" message. Each sign-in gets its own token. The cookie is `HttpOnly`, `Secure` and `SameSite=Strict`.
- **Changing `ADMIN_PASSWORD`** (or `ENCRYPTION_KEY`) signs every device out.
- **Login rate limit.** Each client address may fail 5 times, then is locked out for 15 minutes. On top of that, once more than 10 failures have happened across all addresses within 10 minutes, every login attempt is slowed progressively (up to 10 seconds), so many addresses together cannot guess faster, while the real admin can still sign in. Failures also get a small random delay.
- **`ADMIN_PATH`** (optional). When set, the login page, dashboard, their files and the sign-in API live under that path and `/login` and `/dashboard` do not exist. When empty they are at `/login` and `/dashboard`. The public root `/` shows only a blank "OK" page either way.

---

## Authentication

| Caller | How it identifies the connection |
|---|---|
| Your n8n workflows | `X-API-Key: <that connection's key>` header on `/send/...`, `/chats/...`, `/status/...`, and so on. Keys in the query string are not accepted. |
| The dashboard | Admin login cookie, naming the connection in the path: `/sessions/<name>/send/text`, `/sessions/<name>/chats`, and so on. |

Requests made with the dashboard login that change something must also carry a custom header and a matching `Origin`; the dashboard does this itself. API-key requests are not affected.

A key can only ever act on its own connection; using it with another connection's name returns 403. Calling an unscoped path with only the dashboard login returns an error telling you to use `/sessions/<name>/...`.

`GET /health` is public and always returns 200 once the server is up:

```json
{ "success": true, "status": "ok", "database": { "state": "ready", "reason": null, "latencyMs": 12, "slow": false } }
```

`database.state` is `connecting`, `ready`, or `failing` (with a short `reason`).

---

## Webhook payload

Every event is sent to the connection's own webhook URL:

```json
{
  "event": "message.received",
  "connectionId": "0b9c5a52-6f0e-4d52-9c33-0e6a3d7a1f10",
  "connectionName": "main",
  "timestamp": 1718000000000,
  "data": { ... }
}
```

### Verifying the signature

Each request carries these headers. No API key is ever sent.

| Header | Value |
|---|---|
| `X-ADVIX-Signature` | `sha256=` followed by the hex HMAC SHA-256 |
| `X-ADVIX-Timestamp` | Unix time in seconds when this attempt was sent |
| `X-ADVIX-Event` | The event name |
| `X-ADVIX-Delivery` | Unique id, the same across retries (use it to de-duplicate) |

The HMAC key is the connection's **webhook signing secret**, and the signed text is `<timestamp>.<raw request body>`. Reject the request if the signature does not match, or if the timestamp is more than about 5 minutes old (replay protection). Node example:

```js
const crypto = require('crypto');
function verify(rawBody, headers, secret) {
  const ts = headers['x-advix-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(headers['x-advix-signature'] || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

Failed deliveries are retried 3 times. Redirects are not followed, so use the final URL.

Webhook URLs must be `https://` when `BASE_URL` is https, and must not point to a private, loopback, link-local or cloud-metadata address. This is checked when the URL is saved and again on every delivery. `media.url` in a webhook is a signed link that stops working after 6 hours; download the file promptly.

### Events

| Event | Trigger |
|---|---|
| `message.received` | New inbound message (text, media, etc.) |
| `message.status` | Delivery ack changed: `sent`, `delivered`, `read`, `played` |
| `message.reaction` | Reaction added or removed |
| `message.deleted` | Message deleted |
| `message.edited` | Message edited |
| `status.received` | Someone posted a status / story |
| `group.participants.update` | Member added / removed / promoted / demoted |
| `group.updated` | Group name, description or settings changed |
| `call.received` | Incoming voice or video call |
| `contact.updated` | Contact name or pushname changed (off by default) |
| `presence.update` | Online / typing / offline presence (off by default) |

### `message.received` data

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

### `message.status` data

```json
{ "chatId": "254712345678@s.whatsapp.net", "messageId": "ABCDEF123456", "status": "delivered" }
```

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

### Connection info & health

| Method | Endpoint | Auth | Notes |
|---|---|:---:|---|
| GET | `/health` | none | Always 200 once up; includes database state |
| GET | `/session` | API key | Info for the connection the key belongs to |
| POST | `/session/logout` | API key | Unlinks that connection from WhatsApp. Link it again from the dashboard. |

### Managing connections (dashboard login only)

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/sessions` | List connections |
| POST | `/sessions` | Create. Body `{ name, webhookUrl? }`. Returns the API key and signing secret once. |
| PUT | `/sessions/:name` | Body `{ webhookUrl?, settings?: { events?, downloadMedia? } }` |
| POST | `/sessions/:name/rotate-key` | New API key, shown once |
| POST | `/sessions/:name/rotate-secret` | New webhook signing secret, shown once |
| DELETE | `/sessions/:name` | Remove the connection |
| POST | `/sessions/:name/pair/code` | Body `{ phone }`. Returns a pairing code. |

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
            Header:  X-API-Key: <that connection's key>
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

| ✅ Simple | ✅ Disk-free | ✅ Link-durable | ✅ Zero-Cost Friendly |
|:---------:|:-------------------:|:-------------------:|:---------------------:|
| Many numbers, one gateway, no bloat | Nothing important lives on disk | Encrypted Postgres storage for redeploy-proof links | Free-tier hosting friendly (Render, Aiven, Supabase) |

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
