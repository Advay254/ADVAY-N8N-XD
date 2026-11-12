<div align="center">

# ADVIX-MD

**A self-hosted WhatsApp to HTTP gateway for n8n and anything else that speaks HTTP.**

Many numbers, one gateway. Signed webhooks in, plain HTTP out, a safety engine in between.

`Node` &nbsp;|&nbsp; `Express` &nbsp;|&nbsp; `Baileys 6.7.22` &nbsp;|&nbsp; `Postgres` &nbsp;|&nbsp; `Render`

Version 1.6.1

</div>

---

## At a glance

| | |
|---|---|
| **Connections** | Every WhatsApp number is its own connection with its own API key, webhook URL, signing secret and settings. |
| **Inbound** | Events become signed webhook calls. Failed deliveries are retried for at most 5 minutes, then deleted. |
| **Outbound** | Plain HTTP requests with an `X-API-Key` header. Every send passes the safety engine. |
| **Safety** | Warm-up limits, human-like pacing, a queue, cold outreach rules and a protected pause. Limits can be lowered, never raised. |
| **Storage** | Postgres holds settings, logins and the saved safety state. Nothing is kept longer than 25 hours except configuration. |
| **Dashboard** | Phone first. Connections, chats, contacts, groups, status, view once, API reference, safety guide and settings. |

> **Note.** No persistent disk is needed. Everything that must survive a redeploy lives in Postgres. The two optional features that keep files (S3 storage and View once) use your own S3 bucket for that. Without S3, View once files sit on the server disk, which a free Render service wipes on every redeploy.

## Contents

| Start here | Use it | Understand it |
|---|---|---|
| [1. Deploy](#1-deploy-on-render) | [5. Add a connection](#5-add-and-link-a-connection) | [8. Ban protection](#8-ban-protection) |
| [2. Database](#2-database-setup) | [6. Dashboard](#6-the-dashboard) | [9. Webhooks](#9-webhooks) |
| [3. Environment variables](#3-environment-variables) | [7. Authentication](#7-authentication) | [10. Data retention](#10-data-retention) |
| [4. Upgrading](#4-upgrading) | [11. API reference](#11-api-reference) | [13. Phone number format](#13-phone-number-format) |
| | [12. n8n examples](#12-n8n-examples) | [14. What changed](#14-what-changed-by-version) |

---

## 1. Deploy on Render

1. Create a Postgres database (the Supabase or Aiven free tier both work, see [Database setup](#2-database-setup)) and copy its connection string.
2. Push this repository to GitHub. In Render choose New, Web Service, and select it.
3. Set Build command `npm install`, Start command `node index.js`, and Health check path `/health`.
4. Under Environment add the variables from the [table below](#3-environment-variables). At minimum: `DATABASE_URL`, `ENCRYPTION_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `BASE_URL`.
5. Deploy. The service starts listening immediately and connects to the database in the background, so the deploy goes green even if the database is slow. If the database cannot be reached, `GET /health` still returns 200 and shows the exact state, and the dashboard shows a banner with the reason.
6. Open `<BASE_URL>/dashboard` (or `<BASE_URL>/<ADMIN_PATH>/dashboard` if you set `ADMIN_PATH`), sign in, and [add your first connection](#5-add-and-link-a-connection).

**Redeploys.** Render runs the old and new instance side by side for a short while. Each connection has a lease in the database, and only the instance holding it runs that WhatsApp socket, so the two never fight over an account. On shutdown the old instance closes sockets without logging out, saves the safety counters and releases its leases. The new instance reconnects every linked connection by itself, with its existing credentials and no re-pairing. To avoid looking like a mass reconnect from one address, the first connection reconnects at once and the others follow with random 20 to 60 second gaps.

**The public root.** The path `/` serves the landing page. The interface uses the system font stack and inline icons only. Nothing is loaded from other sites except the optional Buy Me A Coffee widget on the dashboard. The landing page does not link to the login page or the dashboard.

---

## 2. Database setup

The tables (`gw_` prefix) are created automatically on boot inside one transaction guarded by a Postgres advisory lock. There is no SQL to run by hand. Every change in a new version is additive (new tables and columns only). See [what changed by version](#14-what-changed-by-version) for the additions.

TLS is controlled only by `DATABASE_SSL`. Any `sslmode=` in the connection string is removed, because it would silently override the setting.

### Supabase

Do not use the "Direct connection" host (`db.<ref>.supabase.co`). It only works over IPv6 and Render has no IPv6. Use the pooler:

1. Supabase dashboard, Connect, Session pooler (port `5432`).
2. Copy that string. The user looks like `postgres.<project-ref>`, the host like `aws-0-<region>.pooler.supabase.com`.
3. Use it as `DATABASE_URL`, with `DATABASE_SSL=require`.

Use session mode (port 5432), not transaction mode (port 6543).

### Aiven

1. Open your PostgreSQL service and copy the Service URI. Use it as `DATABASE_URL`.
2. Download the CA certificate from the same page.
3. Set `DATABASE_SSL=verify` and paste the whole certificate into `DATABASE_CA_CERT` (real line breaks, or one line with `\n`, or base64 all work).

To skip certificate verification, leave `DATABASE_SSL=require` (the default).

### If it will not connect

The real error code and message are written to the Render logs on every failed attempt (the connection string never is). The short reason is shown in the dashboard banner and in `GET /health`.

| You see | Meaning |
|---|---|
| `ENETUNREACH` or `EADDRNOTAVAIL` | IPv6-only host. On Supabase use the pooler string. |
| `ETIMEDOUT` | Host unreachable or blocked by an IP allow-list. |
| `28P01` | Wrong user or password. |
| `Tenant or user not found` | Supabase pooler user must be `postgres.<project-ref>`. |
| `SELF_SIGNED_CERT_IN_CHAIN` (with `verify`) | Paste the provider CA into `DATABASE_CA_CERT`, or use `require`. |
| `ENCRYPTION_KEY_MISMATCH` | `ENCRYPTION_KEY` differs from the one this database was first used with. |

---

## 3. Environment variables

These are the only variables the app reads. No version since 1.2.0 has added, renamed or removed one.

| Variable | Required | What it does |
|---|:---:|---|
| `DATABASE_URL` | yes | Postgres connection string. |
| `DATABASE_SSL` | no | `require` (default: encrypted, not verified), `verify` (verified, uses `DATABASE_CA_CERT` if set), or `off`. |
| `DATABASE_CA_CERT` | no | Provider CA certificate (PEM) for `DATABASE_SSL=verify`. |
| `ENCRYPTION_KEY` | yes | Encrypts credentials and webhook secrets, and signs the admin login cookie. Refuses to start if missing or weak. Never change it after first use. |
| `ADMIN_USERNAME` | yes | Dashboard login. |
| `ADMIN_PASSWORD` | yes | Dashboard login. Use 12 or more characters. A short or weak one only produces a warning in the logs. |
| `ADMIN_PATH` | no | Hides the login page and dashboard under a path of your choice, for example `my-private-area`, giving `<BASE_URL>/my-private-area/login`. Leave empty for the plain `/login` and `/dashboard`. |
| `BASE_URL` | yes | Public URL of this service, used for media links. |
| `MAX_CONNECTIONS` | no | Starting value for the maximum number of connections. Default `3`. The dashboard can change it. |
| `PORT` | no | Default `3000` (Render sets it). |
| `LOG_LEVEL` | no | `warn` (default), `error`, `info` or `debug`. Secrets are never logged. |

The ban protection limits are not environment variables on purpose. They are fixed in `src/safety/constants.js` and cannot be raised.

**Generating secrets.** `ENCRYPTION_KEY` (64 hex characters): `openssl rand -hex 32`. Store a copy somewhere safe. If it is lost, existing links cannot be recovered and every connection must be linked again. `ADMIN_PASSWORD`: any long random string, for example `openssl rand -base64 24`.

---

## 4. Upgrading

Copy the new files over the old ones and redeploy. Nothing else is needed.

- Every database change is additive and runs by itself on boot.
- No environment variable is added, renamed or removed.
- Existing connections keep running with no re-pairing and no change to their API keys, signing secrets, webhook addresses or settings.
- Existing endpoints, request fields and response shapes are unchanged. Responses only gain fields.
- A number that was a known sender or had a chat before the upgrade does not become cold outreach afterwards, because the saved known senders list is kept.

---

## 5. Add and link a connection

1. Open the dashboard and sign in.
2. On the Connections screen press Add connection. Step 1: enter a name (for example `main`) and, optionally, your n8n webhook URL.
3. Step 2 shows the API key and webhook signing secret once. Copy both, tick the box to confirm, and continue. New ones can be issued later from the connection's Webhook and keys tab (Rotate).
4. Step 3: enter the phone number with country code (digits only, no plus sign) and press Get pairing code.
5. On the phone: WhatsApp, Settings, Linked Devices, Link a Device, "Link with phone number instead", and enter the code.
6. The screen switches to Connected. The link is stored encrypted in the database and survives redeploys.
7. Open the connection and use the Webhook and keys tab to choose which events are forwarded (presence and contact updates are off by default), whether inbound media is downloaded, the largest file size (default 20 MB, never more than 50 MB) and how long failed deliveries are retried.

A number that has just been linked starts its [warm-up](#warm-up-by-connection-age) from day 1. Reconnecting an already linked number never restarts it.

To call the API for a connection, send its key: `X-API-Key: <key>`. The key identifies the connection, so paths such as `/send/text` need no connection name.

---

## 6. The dashboard

| Place | What it does |
|---|---|
| **Connections** | The list, and a detail page per connection with Overview, Webhook and keys, Activity, Conversations, Auto status and Danger zone tabs. The Conversations tab holds the Message batching card, the Human takeover card, the list of paused chats, the Chat history card and the Self-chat commands card. |
| **Chats, Contacts, Groups, Status** | Act on one connection at a time, chosen with the switcher in the top bar (the choice is kept in the page address and in the browser). They show a button to the right place when no connection exists or the chosen one is not connected. |
| **View once** | The view once photos, videos and voice notes kept for 24 hours after they were sent: a thumbnail grid with sender, group or private chat, preview, download and delete, and the switch that turns capture on for the chosen connection. See [View once](#view-once). |
| **API reference** | Every route with copyable curl and n8n examples. |
| **Safety guide** | Reads its numbers from the server. |
| **Settings** | Global values stored in the database (see below), the S3 storage for media card, and a read-only card, What is kept and for how long. |
| **Account** | Who is signed in and when the 6 hour session ends. |

Every send shows its safety result in plain words (sent, queued with the reason and wait, or refused with the reason and retry time), and usage bars show the limits. History is limited to what arrived since the connection started.

**Settings holds:** the maximum number of connections (1 to 50), the largest media file any connection may accept (1 to 50 MB) and the webhook retry count (1 to 10, the most attempts for one event; each connection's retry window can end them sooner).

**The Webhook and keys tab holds:** the webhook address, the events to send, media download and size, the retry window in minutes (0 to 5, default 5), a test button, a Recent deliveries card (the last 50 attempts) and the key and secret rotation.

### Admin login

- Credentials are the plain `ADMIN_USERNAME` and `ADMIN_PASSWORD` variables. The password is hashed at startup (scrypt) and compared in constant time.
- A login lasts exactly 6 hours and activity does not extend it. The cookie is `HttpOnly`, `Secure` and `SameSite=Strict`.
- Changing `ADMIN_PASSWORD` or `ENCRYPTION_KEY` signs every device out.
- Each client address may fail 5 times and is then locked out for 15 minutes. Many failures across addresses slow every attempt progressively.
- With `ADMIN_PATH` set, the login page, dashboard, their files and the sign-in API live under that path, and `/login` and `/dashboard` do not exist.

---

## 7. Authentication

| Caller | How it identifies the connection |
|---|---|
| Your workflows | `X-API-Key: <that connection's key>` header on `/send/...`, `/chats/...`, `/status/...`, `/safety/...` and so on. Keys in the query string are not accepted. |
| The dashboard | Admin login cookie, naming the connection in the path: `/sessions/<name>/send/text`, and so on. |

A key can only act on its own connection (another connection's name returns 403). `GET /health` is public and always returns 200 once the server is up:

```json
{ "success": true, "status": "ok", "database": { "state": "ready", "reason": null, "latencyMs": 12, "slow": false } }
```

---

## 8. Ban protection

Every outbound action that can get a number restricted passes through a per-connection safety engine (`src/safety`). It is built for automation. Replying to people who message the number is low risk and allowed in volume. The engine only stops the patterns that actually get numbers restricted: sudden volume from a new number, cold messaging, bursts, the same text to many strangers, and bulk lookups or group actions.

Limits are per connection, never shared. They are hard ceilings in code. They cannot be raised by an environment variable or from the dashboard. A connection can only lower them with its `limitScale` setting (`PUT /sessions/<name>` with `{ "settings": { "limitScale": 0.5 } }`, range 0.1 to 1).

Read the real numbers from a running service: `GET /safety/limits`.

### Warm-up by connection age

Age is the time since the connection was first linked. After day 21 the ceiling applies for good. A connection linked for more than 21 days, or one with no recorded link time, gets the ceiling at once.

| Connection age | All messages per day | Cold outreach per day | Group-only cold outreach per day |
|---|---:|---:|---:|
| Days 1 to 3 | 200 | 10 | 5 |
| Days 4 to 7 | 400 | 20 | 10 |
| Days 8 to 14 | 700 | 40 | 20 |
| Days 15 to 21 | 1000 | 60 | 30 |
| After day 21 (ceiling) | 1500 | 100 | 50 |

Other limits at the ceiling. Earlier ages use proportionally lower values (scaled by daily messages divided by 1500) but never below half of the ceiling value.

| Limit | Ceiling | Day 1 to 3 |
|---|---:|---:|
| Messages per minute | 12 | 6 |
| Messages per hour | 188 (one eighth of the day) | 25 |
| Number existence checks per hour | 60 | 30 |
| Profile picture, about, group list and group info lookups per day | 100 | 50 |
| Reactions per day (polls count as messages) | 400 | 200 |
| Status posts per day | 10 | 5 |
| Status views per day | 500 | 250 |
| Status likes, reactions and replies per day, together | 150 | 75 |
| Groups created per day | 3 | 2 |
| Participants added to groups per day | 60 | 30 |
| Participants removed from groups per day | 60 | 30 |
| Waiting items in the queue | 200 | 100 |

Counters use rolling windows (the last 24 hours, hour or minute), not a midnight reset.

### Cold outreach and replies

**Cold outreach** means this connection starts a conversation with a number that is not a saved contact on the phone, has no chat on the phone, and has not messaged this connection. The rule exists to stop someone from collecting numbers, for example from groups, and sending automated messages to people they have never chatted with.

Answering a person who wrote first is never cold outreach, however new their number is. It only counts towards the overall message limits.

A number is **not** cold when any of these is true:

- It is a saved contact: a contact record from the phone that carries a saved name. A push name alone (the name a person chose for themselves, seen on a message) does not count.
- It has a chat on the phone that this gateway did not start.
- It has sent a message to this connection.
- It is on the saved known senders list.

Anything unknown, or not synced yet, counts as cold. `GET /safety/classify/<number>` shows how the engine sees a number.

**No reply, no second cold message.** After a cold message to a number (sent, or still waiting in the queue), further messages to that number are refused with `409` and the rule `awaiting_reply` until that number replies. A chat that the gateway starts appears as a new chat on the phone. That does not make the number known: it stays cold until the person actually replies. The record is kept for 25 hours. After it expires the number is treated as cold again and counts against the daily cap.

**Numbers seen only through a shared group** (as a participant or the sender of a group message, and not a contact, not a chat, not a sender to this connection) get a tighter cap: half of the daily cold outreach cap for the connection's age, rounded up and never below 2. Those messages also count inside the normal cap. This information is kept in memory for 25 hours at most. Where a number is not known to come from a group it is plain cold.

**Registration check.** Before a cold message the number is checked against WhatsApp, and the answer is cached for at most 25 hours (6 hours for numbers that are not registered). A number that is not registered is refused with `422` and the rule `number_not_on_whatsapp`, and the message is not counted.

> **After a restart.** Contacts and chats are kept in memory only and are rebuilt from WhatsApp events. After a restart they may be incomplete until WhatsApp sends them again. The saved known senders list (people who messaged this number, and chats seen earlier) is what protects those numbers from being treated as cold in the meantime. The gateway does not write contacts or chats to the database.

The JSON key names stay as they were (`firstContactPerDay`, `first_contact_daily_limit`, `first_contact_pacing`, `low_reply_ratio`). New keys sit beside them (`coldOutreachPerDay`, `groupColdOutreachPerDay`).

### Human-like timing

- Between messages: a random 1.5 to 5 seconds when replying to someone who messaged in the last 24 hours, 3 to 10 seconds to people who messaged before, and a random 8 to 25 seconds between cold outreach messages. Reactions and status actions use 1 to 3 seconds, group actions 3 to 8 seconds.
- Before each text send the connection shows typing for a time proportional to the message length (with random variation), then stops typing and sends.
- Sends never go out at perfectly regular intervals.
- The connection is never marked online on connect. Presence updates and read receipts are only ever sent when an API call explicitly asks for them (`/send/typing`, `/send/read`, `/chats/:id/read`, `/status/view`).

### Duplicates and bulk

- The exact same message to the same recipient within 60 seconds is refused (`duplicate_message`).
- The same text to more than 5 different cold recipients within an hour is stopped (`identical_bulk_message`). Vary the text or wait.
- To protect against your own retries, send an [Idempotency-Key](#sending-twice-by-accident).

### Queue, 202, 409 and 429

When a send cannot go out right now it is queued (bounded, per connection). A queued item older than 30 minutes is dropped.

| Answer | When | What you get |
|---|---|---|
| `200` | The action finished within about 25 seconds | The normal success body, for example `{ "success": true, "messageId": "..." }` |
| `202` | It is still waiting after about 25 seconds, or the wait is clearly longer | `{ "success": true, "queued": true, "status": "queued", "queueId": "...", "rule": "...", "reason": "...", "estimatedWaitSeconds": 40 }`. The outcome arrives as a `send.completed` or `send.failed` webhook event. |
| `409` | A cold message to this number is still waiting for a reply, or the chat is paused for a human, or the number is human-only | `{ "success": false, "error": "...", "rule": "awaiting_reply" }`, `chat_paused` (with `pausedUntil`) or `human_only` |
| `429` with `Retry-After` | A daily limit is used up, the queue is full, a duplicate or bulk rule applies, or the connection is in a protected pause | `{ "success": false, "error": "...", "rule": "daily_message_limit", "retryAfterSeconds": 3600, "limit": 1500, "used": 1500 }` |
| `422` | The number is not on WhatsApp, one request needs more than the daily limit allows, or an idempotency key was reused for a different request | `{ "success": false, "error": "...", "rule": "number_not_on_whatsapp" }` |

Every `rule` value: `daily_message_limit`, `first_contact_daily_limit`, `group_cold_outreach_daily_limit`, `awaiting_reply`, `reaction_daily_limit`, `status_post_daily_limit`, `status_view_daily_limit`, `status_interaction_daily_limit`, `group_create_daily_limit`, `group_add_daily_limit`, `group_remove_daily_limit`, `number_check_hourly_limit`, `lookup_daily_limit`, `queue_full`, `duplicate_message`, `identical_bulk_message`, `number_not_on_whatsapp`, `protected_pause`, `chat_paused`, `human_only`, `idempotency_key_reused`, `invalid_idempotency_key`. In a `202` the `rule` explains the delay: `pacing`, `first_contact_pacing`, `queue_position`, `minute_message_limit`, `hourly_message_limit`, `number_check_hourly_limit`, `waiting_for_connection`, `health_slowdown`.

### Sending twice by accident

Send routes (`/send/...` and the `/status/...` posts) accept an optional `Idempotency-Key` header, or an `idempotencyKey` field in a JSON body, of 1 to 128 printable characters with no spaces.

| Situation | Result |
|---|---|
| The same key arrives again for the same connection within 3 minutes | Nothing is sent again. The original answer comes back with `"duplicate": true`. A `202` answer repeats the same `queueId`. |
| The first request is still running | The second one waits and returns the same result. |
| The same key with a different request | `422` with the rule `idempotency_key_reused`. |
| The first request was refused or failed | It is not remembered. Retrying with the same key runs again, because nothing was sent. |
| No key | Behaves exactly as before. |

Keys are kept in memory only, per connection, for exactly 3 minutes. A restart forgets them. For file uploads (multipart), send the key as the header; the upload is compared by its type and size.

### Health, slowdown and protected pause

The engine watches each connection: the failure rate over the last 50 sends (above about 15 percent slows it down), repeated rejected sends, repeated disconnects in a short time, a very low reply ratio once at least 20 cold outreach messages have been made that day, and any forbidden or logged-out reason from WhatsApp.

- Warning signs increase the delays (health rating `caution`). Normal use, including steady automatic replies, never triggers this.
- Serious signs start a protected pause of a few hours (health rating `protected_pause`): a failure rate above 40 percent, 10 rejected sends in a row, 6 disconnects in 10 minutes, or a forbidden or logged-out disconnect (24 hours). During a pause sends are refused with `429` and `Retry-After`, a `connection.paused` webhook event is sent, and `connection.resumed` when it ends.
- A forbidden (403) disconnect stops all reconnecting for that connection immediately.
- Reconnects use exponential backoff with random jitter and never a tight loop. There is no automatic reconnect after logged out, forbidden or connection replaced. After "connection replaced" call `POST /session/reconnect` (or redeploy).

### Safety routes

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/safety` | Today's usage against the limits for every action type, the warm-up stage and when the ceiling next rises, the health rating (`good`, `caution`, `protected_pause`) with a plain sentence, the end of any pause, and the queue length |
| GET | `/safety/limits` | The constants themselves: ceilings, warm-up schedule, pacing ranges, thresholds |
| GET | `/safety/classify/:jid` | How the engine sees a number right now: `cold_outreach`, `reply` or `known`, with the reason |
| GET | `/safety/queue/:queueId` | State of a queued or recently finished action |
| GET | `/activity` | Recent events for the connection (connected, disconnected, paused, resumed, failed send, message sent), newest first |

---

## 9. Webhooks

Every event is sent to the connection's own webhook URL as a signed `POST`:

```json
{
  "event": "message.received",
  "connectionId": "0b9c5a52-6f0e-4d52-9c33-0e6a3d7a1f10",
  "connectionName": "main",
  "timestamp": 1718000000000,
  "data": { }
}
```

### Delivery rules

Delivery never blocks message handling. Each connection has its own small in-memory queue (at most 500 waiting events; the oldest are dropped beyond that). Several deliveries run at once, so events can arrive slightly out of order. Use `timestamp` and `X-ADVIX-Delivery` if order or duplicates matter.

| Receiver answer | What happens |
|---|---|
| Any `2xx` | Delivered. Done. |
| `404` or `410` | The receiver is not active. The event is dropped at once, never retried, and no copy is kept. |
| Other `4xx`, except `408` and `429` | Not retried. Logged with the status and dropped. |
| `408`, `429`, `5xx`, a timeout or a network error | Temporary. Retried after about 5 seconds, 20 seconds, 60 seconds and then every 2 minutes, with random jitter, while the event is younger than the connection's retry window. |

**The retry window** is a per-connection setting, `webhookRetryMinutes`, from 0 to 5 minutes (default 5). It can never exceed 5 minutes. With 0 there are no retries at all. When an event reaches the age of the window it is deleted, and it is never delivered later, even if the receiver recovers a second afterwards. This also holds while the circuit breaker is open. A receiver that has just been switched on never receives a flood of old events. The global webhook retry count in Settings is the most attempts for one event, and it can only make an event end sooner, never outlive the window.

**When a receiver recovers,** the events younger than the window that were waiting are delivered oldest first, one at a time, with a random gap of 1 to 3 seconds. Events that were held back carry two extra fields at the top level of the body, beside `timestamp`: `"delayed": true` and `"ageSeconds"` (the age of the event when it was delivered). Events delivered on the first attempt do not carry them, so existing workflows are unaffected. The signature covers the exact body that is sent.

**Nothing about a failed delivery is written to the database.** A restart drops whatever was waiting. There is no replay button and no way to bring a dropped event back.

After repeated failures a circuit breaker stops contacting a dead receiver for a while (30 seconds, doubling up to 10 minutes) and then probes it with a single request. Redirects are not followed, so use the final URL.

**The delivery log.** `GET /deliveries` returns the last 50 attempts for the connection, newest first: time, event type, delivery id, outcome (`delivered`, `will retry`, `dropped`, `expired`), status code or error class, attempt number and the reason when dropped. It is kept in memory, for at most 25 hours, and never contains message content, request bodies, headers or secrets. The dashboard shows it on the Webhook and keys tab.

Webhook URLs must be `https://` when `BASE_URL` is https, and must not point to a private, loopback, link-local or cloud-metadata address. This is checked when the URL is saved and again on every delivery. `media.url` is a signed link that stops working after 7 minutes (or after the days you chose, when [S3 storage](#s3-storage-for-media) is on). The file itself is deleted after 7 minutes, and an expired or deleted link answers `410` with the error `File expired and deleted. Media is kept for 7 minutes after it is received.`.

### Verifying the signature

Each request carries these headers. No API key is ever sent.

| Header | Value |
|---|---|
| `X-ADVIX-Signature` | `sha256=` followed by the hex HMAC SHA-256 |
| `X-ADVIX-Timestamp` | Unix time in seconds when this attempt was sent |
| `X-ADVIX-Event` | The event name |
| `X-ADVIX-Delivery` | Unique id, the same across retries (use it to de-duplicate) |

The HMAC key is the connection's webhook signing secret and the signed text is `<timestamp>.<raw request body>`. Reject the request if the signature does not match or the timestamp is more than about 5 minutes old.

**Verifying in n8n.** Set the Webhook node's Options, "Raw Body" to on, so the exact bytes are available as binary data. Then add a Code node right after the Webhook node (Run Once for All Items) with the secret stored in a credential or variable instead of the code:

```js
const crypto = require('crypto');                     // allow with NODE_FUNCTION_ALLOW_BUILTIN=crypto on self-hosted n8n
const SECRET = $env.ADVIX_WEBHOOK_SECRET;             // or paste the secret here for a quick test
const item = $input.first();

const headers = item.json.headers;
const ts = headers['x-advix-timestamp'];
const sig = headers['x-advix-signature'] || '';
const raw = Buffer.from(item.binary.data.data, 'base64').toString('utf8');   // the raw body

const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
const a = Buffer.from(expected), b = Buffer.from(sig);
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
const valid = fresh && a.length === b.length && crypto.timingSafeEqual(a, b);

if (!valid) throw new Error('Invalid ADVIX signature');
return [{ json: JSON.parse(raw) }];
```

Anything after the Code node only runs for authentic requests. Plain Node:

```js
function verify(rawBody, headers, secret) {
  const ts = headers['x-advix-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(headers['x-advix-signature'] || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

### Events

| Event | Trigger |
|---|---|
| `message.received` | New inbound message, including messages that arrived while the service was reconnecting |
| `message.status` | Delivery ack changed: `sent`, `delivered`, `read`, `played` |
| `message.reaction` | Reaction added or removed |
| `message.deleted` | Message deleted |
| `message.edited` | Message edited |
| `status.received` | Someone posted or deleted a status |
| `status.auto_viewed` | The automatic feature viewed a status. Data: `statusKey`, `messageId`, `poster`, `posterPhone`, `postedAt`, `viewedAt`, `likeScheduled` (on by default) |
| `status.auto_liked` | The automatic feature liked a status it had viewed. Data: `statusKey`, `messageId`, `poster`, `posterPhone`, `postedAt`, `viewedAt`, `likedAt` (on by default) |
| `chat.paused` | Human takeover paused a chat because you replied from your phone, or a pause was started by hand. Data: `chatId`, `phone`, `pausedUntil`, `reason`. Off by default, for every connection |
| `chat.resumed` | A paused chat is active again (it expired, was resumed by hand, or takeover was switched off). Data: `chatId`, `phone`, `reason`. Off by default, for every connection |
| `group.participants.update` | Member added, removed, promoted or demoted |
| `group.updated` | Group name, description or settings changed |
| `call.received` | Incoming voice or video call |
| `contact.updated` | Contact name or pushname changed (off by default) |
| `presence.update` | Online, typing or offline presence (off by default) |
| `send.completed`, `send.failed` | A queued send finished or failed (always delivered). Data: `queueId`, `action`, `to`, and `messageId` or `error` and `rule`. |
| `connection.paused`, `connection.resumed` | Protected pause started or ended (always delivered). Data: `reason`, `code`, `pausedAt`, `resumesAt`. |

The system events (`send.completed`, `send.failed`, `connection.paused`, `connection.resumed`) are always delivered to a connection that has a webhook URL, whatever its event filter says, and follow the same delivery rules.

### `message.received` data

```json
{
  "chatId":          "254712345678@s.whatsapp.net",
  "messageId":       "ABCDEF123456",
  "fromMe":          false,
  "sender":          "254712345678@s.whatsapp.net",
  "senderPhone":     "254712345678",
  "senderLid":       null,
  "chatPhone":       "254712345678",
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

When WhatsApp identifies a person by a `lid` instead of a phone number, `senderPhone` and `chatPhone` carry the real phone number where it can be determined, and `senderLid` carries the lid. `type` is the real content type (`text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contact`, `poll`, `reaction`, `protocol` and so on). Encryption housekeeping keys are never reported as the type.

### Message batching and the `batch` object

Optional and **off for every connection**. Switch it on in the dashboard (Connections, open a connection, Conversations tab, Message batching card) or with `PUT /batching/settings`. People often send several short messages in a row ("hi", "I need help", "with my order"). With batching on, the gateway waits until the person has finished and sends your webhook **one** `message.received` event with everything combined. It only changes when your workflow is told: replies are never delayed, and the safety engine and the message store still see every message at once.

| Setting | Default | Range |
|---|---|---|
| `enabled` | off | on or off |
| `quietSeconds` | 4 | 2 to 15. How long to wait after the latest message. |
| `maxHoldSeconds` | 12 | 5 to 30, and never lower than `quietSeconds`. The longest a batch may wait from its first message, however many messages keep arriving. |

The ceilings (15 seconds quiet time, 30 seconds maximum hold, 20 messages and 8000 characters per batch) are constants in `src/safety/constants.js` (`BATCHING`) that no setting can raise.

How it behaves:

- Only plain text messages from another person in a **direct chat** are batched. Group messages, messages sent by the connection itself, statuses and everything that is not plain text are never batched.
- One batch per chat. The first message starts it. Each new message restarts the quiet timer, but the batch is delivered no later than the maximum hold after its first message.
- Smart waiting: when the latest message looks unfinished (it ends with a comma, a colon, a semicolon, an ellipsis, or a word such as `and`, `but`, `or`, `so`, `because`) the gateway waits 1.5 times the quiet time. When it ends with a full stop, question mark or exclamation mark it waits about 60 percent of the quiet time, never less than 2 seconds. Both are capped by the maximum hold.
- A batch is delivered at once at 20 messages or 8000 characters.
- An image, video, audio or voice note, document, location, contact, poll or sticker delivers the pending text batch of that chat immediately and is then delivered as a normal `message.received` event, in the original order. Media is never held.
- A message deleted before its batch is delivered is removed from the batch (an empty batch is dropped). A message edited before delivery uses its new text. The `message.deleted` and `message.edited` events are still sent as before.
- Batches are held in memory only, for at most 30 seconds. On a termination signal every pending batch is delivered before the webhook queue is flushed, so a normal redeploy loses nothing. Switching batching off delivers pending batches at once. A connection that is removed or logged out discards its batches.
- The batch goes through the normal webhook queue with all of its rules: event toggles (if `message.received` is off, batching does nothing), signing, the retry window and the delivery log. Each delivered batch also adds a `batch.delivered` entry (message count and wait time) to the Activity list.

The event is built exactly like a normal `message.received` event from the **last** message of the batch, so `messageId`, `timestamp`, `sender` and the other fields are the last message's. `text` holds all the texts joined with a single line break, in the order received. `quotedMessageId` is the one of the last message that quoted something. A `batch` object is added to `data`. **Messages that are not batched have no `batch` object**, so existing workflows keep working unchanged.

```json
{
  "chatId": "254712345678@s.whatsapp.net",
  "messageId": "ABCDEF123458",
  "timestamp": 1718000004000,
  "type": "text",
  "text": "hi\nI need help\nwith my order",
  "batch": {
    "count": 3,
    "firstTimestamp": 1718000000000,
    "lastTimestamp": 1718000004000,
    "waitedMs": 7600,
    "items": [
      { "id": "ABCDEF123456", "text": "hi", "timestamp": 1718000000000 },
      { "id": "ABCDEF123457", "text": "I need help", "timestamp": 1718000002000 },
      { "id": "ABCDEF123458", "text": "with my order", "timestamp": 1718000004000 }
    ]
  }
}
```

Each item also carries `quotedId` when that message quoted another. The other `message.received` fields (`sender`, `senderPhone`, `pushName`, `isGroup` and so on) are present as usual and are left out of the example for brevity.

### Human takeover

Optional and **off for every connection**. Switch it on in the dashboard (Connections, open a connection, Conversations tab, Human takeover card) or with `PUT /takeover/settings`. When you answer a private chat yourself from the phone, the bot should stop talking in that chat. With takeover on, a reply you send from your own phone pauses that chat for the configured time (default 120 minutes, allowed 5 to 1440). Each new reply of yours restarts the pause; a pause is never shortened, and never longer than 24 hours.

**What counts as a human reply.** A message from your own number, in a private chat, that this gateway did not send itself, of a real content type (text, image, video, audio, document, sticker, location, contact, poll). Reactions, protocol messages (deletes, edits, receipts), status posts, messages older than 2 minutes (for example history that arrives after a reconnect), group chats and messages to your own number never start a pause. Messages sent through the gateway API never start a pause: the gateway remembers the id of every message it sends.

**What a paused chat does.**

- Your webhook receives **no event of any kind** for that chat: not queued, not replayed later. Whatever a person writes during the pause is never delivered. Messages are still saved in the short in-memory store.
- Any batch waiting for that chat (see message batching) is discarded.
- Sends to it are refused with `409` and `"rule": "chat_paused"`, with a plain message and the end time (`pausedUntil`). This is checked when the request arrives and again at the last second, after the typing delay and before the message goes out, so a bot reply that was already on its way when you answered is cancelled.
- Sends that were already queued for the chat (`202`) fail with a `send.failed` event, rule `chat_paused`, when the pause starts. A cancelled send is never retried.
- `ignorePause: true` on a send route lets one send through. It is meant for deliberate sends by the owner through the API, not for bots.
- When the pause ends, or you resume the chat, the bot answers new messages again. Messages sent during the pause are not replayed.

**Human-only numbers.** A list of up to 200 numbers (digits with country code) for which the bot never speaks. Your webhook gets no events from these chats and sends to them are refused with `409` and `"rule": "human_only"`. The list works even when takeover is switched off. `ignorePause: true` overrides the send refusal only; events are never delivered.

**Events.** `chat.paused` and `chat.resumed` exist but are off by default for every connection, including existing ones, so nothing changes until you tick them in the Webhook and keys tab. Message events of a paused chat are never delivered, whatever the toggles.

**Persistence.** Active pauses are saved in the table `gw_chat_pauses` and loaded again when the connection starts, so a redeploy keeps a pause active and it ends on time. A row is deleted when its pause ends, and no row is kept longer than 25 hours. The human-only list and the other settings are stored in the `takeover` column of `gw_connections`. Only the instance that holds the connection's lease evaluates pauses.

**Not built: read on phone.** The optional "also pause when you read the chat on your phone" setting was not added. It needs a read signal that could be confirmed in the WhatsApp library source and by a test, and that was not possible, so it was skipped rather than guessed.

### Chat history

Optional and **off for every connection**, so nothing is stored until you switch it on (dashboard: Connections, open a connection, Conversations tab, Chat history card, or `PUT /history/settings`). The gateway keeps a short rolling record of the recent messages of each personal chat, and your n8n AI agent can read it through `GET /history` as a tool when it needs to remember what was said before. It is never pushed into webhook events.

**What is stored.**

- Only personal (one to one) chats. Never group chats, status updates, broadcast lists, channels, the connection's own number, or numbers on the human-only list.
- Per message: the chat, the message id, the time, who sent it, the type, the text and the id of a quoted message. Who sent it is `contact` (the other person), `bot` (sent through the gateway) or `owner` (typed by a person on the phone or another linked device).
- Text only. For an image, video, audio, document, sticker, location, contact or poll the type is stored with the caption or title if there is one, never the file, media keys or links. Text is cut to 2000 characters.
- The text is encrypted at rest (AES-256-GCM, the same application encryption as the rest of the gateway, bound to the connection id and message id), so a database dump holds no readable message text.
- At most **12 messages per chat**, nothing older than **25 hours**. The chat is stored under the phone number digits when they are known, otherwise under the lid form, and a lookup finds it whichever form WhatsApp used.
- Storing never waits for anything: it is a background write. Messages that arrive while a chat is paused by human takeover, or are held by batching, are stored normally. If the database is unavailable the write is dropped. Edits update the stored text, and a message deleted for everyone is removed. A message is stored once by its id, so the echo of a gateway send never creates a duplicate and stays `bot`.

**Reading it.** `GET /history?chat=254700000000&limit=12` (a phone number or a personal WhatsApp id; limit 1 to 12). It does not count against the safety limits.

```json
{
  "success": true, "found": true, "chat": "254700000000", "count": 2,
  "messages": [
    { "id": "MSG1", "at": "2026-10-17T09:00:00.000Z", "timestamp": 1760691600000, "ageSeconds": 300,
      "from": "contact", "direction": "in", "type": "text", "text": "Is the room available?", "quotedId": null },
    { "id": "MSG2", "at": "2026-10-17T09:01:00.000Z", "timestamp": 1760691660000, "ageSeconds": 240,
      "from": "bot", "direction": "out", "type": "text", "text": "Yes, it is.", "quotedId": "MSG1" }
  ]
}
```

When there is nothing, the answer is still `200`, so an agent can read it:

```json
{ "success": true, "found": false, "chat": "254700000000", "count": 0, "messages": [],
  "note": "No messages recorded with this number. You have either never talked to them, or the last conversation is older than 25 hours." }
```

The same shape is returned, with a different note, when chat history is switched off for the connection or the number is on the human-only list. A group id, a status, a broadcast list, a channel or the connection's own number answers `400`.

**As an n8n tool.** Add an HTTP Request Tool to your AI agent: method `GET`, URL `https://YOUR-SERVER/history`, header `X-API-Key: YOUR_API_KEY`, and one query parameter `chat` that the agent fills in with the phone number. Describe the tool as "Reads the last 12 messages of a personal chat, from the contact, the bot or the owner."

**Deleting.** `DELETE /history?chat=254700000000` removes one chat, `DELETE /history` removes everything stored for the connection. Switching the feature off deletes the connection's stored history at once, and a connection that is deleted or logged out loses its history too.

**Retention.** The table `gw_chat_history` is in the retention registry (25 hours, 12 per chat) and the hourly sweep deletes expired rows. A chat that is read also has its expired rows removed first.

### Self-chat commands

Optional and **off for every connection**. You control the gateway by writing a command in your own "Message yourself" chat (the chat with the connection's own number). Switch it on in the dashboard (Connections, open a connection, Conversations tab, Self-chat commands card) or with `PUT /selfcmd/settings`.

**What is read.** Only messages you wrote yourself, in the chat with your own number, that start with the marker (after spaces are trimmed; letter case matters). Every other chat is never looked at. A message that does not start with the marker is not parsed, logged, stored or counted, nothing is sent for it, and it is handled exactly as before. A command is never sent to your webhook and never stored in the chat history. Messages the gateway sent itself are never commands.

**The marker.** `!!` by default. You can change it to 2 to 12 characters with no spaces that are not only letters or digits (a single character is refused, so `!!`, `##` and `>>` are fine, `abc` and `/` are not). The command word follows the marker with or without a space and in any letter case: `!!status`, `!! Status`.

**Rules.** A command older than 2 minutes is ignored and each message id runs once. At most 30 commands per hour per connection (the rest are ignored silently). Phone numbers are digits with the country code, 7 to 15 digits; a wrong number gets a plain error showing the format. Where a number is accepted you can also use the list number from your last `paused` or `humanonly list` reply (valid for 10 minutes, kept in memory only), for example `!!resume 2`. Commands never message other people, never change limits, keys, secrets, webhook addresses or other settings, and never delete anything.

**Replies.** Short plain text in the same chat, never starting with the marker. They go through the safety engine as a light background action with their own limit of 60 per day, never ahead of normal work, and they count toward the daily message total. Their ids are recorded like every gateway send, so they never start a takeover pause. Replies are not stored in the history. If a limit is reached the reply is dropped silently.

**The commands.**

| Command | What it does | Example |
|---|---|---|
| `!!help` | List the commands. Also: `!!?`. | `!!help` |
| `!!status` | Connection, health, usage today, protected pause, auto status and paused chats. | `!!status` |
| `!!pause <number> [30m|2h]` | Pause the bot in one chat for a while (5m to 24h). Needs human takeover to be on. Also: `!!stop`. | `!!pause 254712345678 2h` |
| `!!resume <number|list number|all>` | Resume one paused chat, or every paused chat. Also: `!!start`. | `!!resume 254712345678`<br>`!!resume 2`<br>`!!resume all` |
| `!!paused` | List the chats paused now, numbered, with when each ends. | `!!paused` |
| `!!humanonly add <number>`<br>`!!humanonly remove <number|list number>`<br>`!!humanonly list` | Manage the numbers the bot never answers. | `!!humanonly add 254712345678`<br>`!!humanonly remove 1`<br>`!!humanonly list` |
| `!!autostatus on|off` | Switch automatic status viewing and liking. | `!!autostatus on` |
| `!!batching on|off` | Switch message batching. | `!!batching on` |
| `!!takeover on|off` | Switch human takeover. | `!!takeover on` |

`autostatus on` switches both automatic viewing and liking; every ceiling and rule still applies, and the reply says so if something blocks it (for example a connection that is too new). Commands that change a setting answer plainly when the database is unavailable.

**Logging and storage.** Each command run writes one entry to the activity list (name, result done, refused or error, time; numbers show only their last 4 digits). The only thing stored in the database is the settings column `self_commands`. Handled ids, command times and the numbered lists live in memory and are cleared by the retention sweep.

### Sent messages and retries

When a recipient's phone cannot open a message it asks the sender to send it again (a retry request). WhatsApp can only be answered if the gateway still has the message. From 1.5.5 the gateway keeps the content of every message it sent (API sends, queued sends, replies you send from your own phone) in memory for up to 25 hours, so a retry request can be answered. Only content is kept, never file bytes. Nothing is written to disk or to the database.

- **Counters.** `GET /safety` returns `retries.retriesReceived` and `retries.retriesUnanswered` for the last 25 hours. The Overview tab of a connection shows both. A growing "not answered" count means messages are being asked for that are no longer held.
- **Log line.** When a requested message is not held, one warning with only the message id and the chat is written, at most once a minute per connection. It never contains message text.
- **Session repair.** Conversations tab, "Reset the session with this contact", or `POST /session-repair`. Use it for one contact whose messages show "Waiting for this message". It removes only the stored encryption session with that contact, which is created again on the next message. Your login, other contacts and pre-keys are not touched.
- **Self-chat command replies** are sent to your own number in its phone number form, even when the command arrived in the lid form.
- **Logs.** Known libsignal console messages and any session object are filtered out before they are printed (`src/consoleFilter.js`). With `LOG_LEVEL=debug` a one-line note without key data is printed instead.

### `status.received` data

```json
{
  "sender": "254712345678@s.whatsapp.net", "senderPhone": "254712345678", "senderLid": null,
  "pushName": "John", "messageId": "3EB0...", "timestamp": 1718000000000,
  "type": "image", "text": "caption", "media": { }
}
```

When a status is deleted, `type` is `protocol` and `deletedMessageId` holds the id of the status that was deleted.

### `message.status` data

```json
{ "chatId": "254712345678@s.whatsapp.net", "messageId": "ABCDEF123456", "status": "delivered" }
```

---

### S3 storage for media

Optional and **off**. By default a downloaded media file lives for 7 minutes and its link stops working then. Switch on S3 storage and the file is uploaded to **your own S3 bucket** instead, and the link in the webhook lasts for the number of days you choose.

Set it up in the dashboard: **Settings, S3 storage for media** (admin login only). Fill in the endpoint, access key ID, secret access key, bucket and region, press **Test connection** (it writes, reads back and deletes a small file), then switch it on and **Save**. It works with Amazon S3 and with S3 compatible providers such as Cloudflare R2, Backblaze B2, DigitalOcean Spaces and MinIO. The secret is stored encrypted and is never shown again.

**Hard limits.** The dashboard can set values only up to these ceilings (in `src/s3/limits.js`, changed only in code): largest file **25 MB** (default 10), keep files at most **30 days** (default 7), total space at most **5000 MB** (default 1000). They keep the feature inside the free tiers of the common providers.

- **Links.** With a **Public URL** set (a public bucket or a CDN) the webhook link is that address plus the file name. Without one the bucket stays private and the link is a gateway link, `/media/s3_<id>.<ext>`, signed like the other media links and valid for the chosen days. It answers with a redirect to a download address made for that request (valid 5 minutes).
- **Nothing breaks if S3 is unavailable.** A file that is too large, a full bucket (total space reached), an unreachable bucket or a database that is down all fall back to the normal 7 minute local link. The webhook keeps working.
- **Deleting.** The gateway deletes each file from the bucket at its expiry (a sweep every 5 minutes), then forgets it. Files are kept under the folder `advix/` of the bucket. The table `gw_s3_objects` holds one row per file (name, size, expiry), nothing else.
- **Changing the bucket.** The bucket, endpoint and region cannot change while files are stored, and the credentials cannot be removed then either, because the gateway needs them to delete the files. Switch S3 off, wait for the files to expire, then change them. A new key for the same bucket can be set at any time.
- **Endpoints on a private network** are refused, as for webhooks.

### View once

Photos, videos and voice notes sent as "view once" can be kept by the gateway so you can look at them later. **Off for every connection until you switch it on** (dashboard, View once, or `PUT /viewonce/settings`).

- **Capture.** While it is on, a view once item is downloaded the moment it arrives (WhatsApp lets the sender delete it as soon as it is opened, so it cannot be fetched later). Only items received while it is on are kept, and only from other people (never your own messages).
- **24 hours from sending.** Each item is deleted for good, file, thumbnail and record, 24 hours after the time it was **sent** (not when it arrived). This is fixed and never extended. An item older than 24 hours on arrival is not kept. A sweep runs every 5 minutes.
- **Encrypted.** The file and the thumbnail are encrypted (AES-256-GCM, key derived from `ENCRYPTION_KEY`) before they are stored. Only someone logged in to the dashboard (or holding the connection's API key) can open them, through the gateway. They are never given a public link.
- **Where it is stored.** On the server disk by default. If [S3 storage](#s3-storage-for-media) is on and the item fits its limits, it goes (still encrypted) to your bucket instead, and the S3 sweeper also removes it. On a free Render service the disk is wiped on every redeploy, so use S3 if you want items to survive a redeploy.
- **Limits.** At most 25 MB per file and 200 items per connection. Over either, the item is not kept (a warning is logged).
- **Dashboard page.** View once, in the sidebar: a thumbnail grid (photos, videos and voice notes, with filter tabs), the sender's name and number, the group name or "Private chat", the time sent and how long is left. Preview in place, download, or delete before the 24 hours are over.
- **Thumbnails** are the small preview WhatsApp sends with the message, so they are low resolution. A voice note has no thumbnail. The full file is available on Preview and Download.
- Keep only what you have the right to keep. Switch it on only where that applies.

## 10. Data retention

**The rule: nothing is kept longer than 25 hours, in memory or in the database, except settings and configuration and the declared exceptions below.**

Three shorter rules sit inside it: a failed webhook delivery is kept at most 5 minutes, downloaded media is deleted after 7 minutes (unless you switch on [S3 storage](#s3-storage-for-media), which keeps it in your own bucket for the days you choose, at most 30), and an idempotency key is remembered for 3 minutes.

One registry (`src/retention.js`) declares the maximum age of every stored item. One sweep runs at startup and then every hour and enforces them. An item without a declared age, or a database table without a declared retention, is reported as an error in the log at startup. The sweep refuses to delete from configuration tables, by an explicit list of tables and columns that are never swept.

The same list is available to the admin login at `GET /settings/retention` and in the dashboard, Settings, What is kept and for how long.

| Item | Where | Kept for at most |
|---|---|---|
| Failed webhook deliveries waiting for a retry | Memory | 5 minutes |
| Webhook delivery log (50 attempts, no content) | Memory | 25 hours |
| Idempotency keys | Memory | 3 minutes |
| Downloaded inbound media and its links | Disk | 7 minutes (or the S3 days below, when S3 storage is on) |
| Recent messages, received statuses, activity list | Memory | 25 hours |
| Ids of messages already handled | Memory | 25 hours |
| Send counters for the daily and hourly limits | Memory and saved state | 24 hours |
| Cold outreach records, group-only numbers, reply times, send results, disconnect times | Memory and saved state | 25 hours |
| Numbers confirmed on WhatsApp | Memory | 25 hours (6 hours if not registered) |
| Duplicate and bulk fingerprints | Memory | 1 minute and 1 hour |
| Finished send summaries, queued sends | Memory | 25 hours, 30 minutes |
| Automatic status schedule and actions | Memory and database (`gw_auto_status`, `gw_auto_actions`) | 25 hours |
| Text messages held for batching | Memory only | At most 30 seconds (the hold ceiling) |
| Recent chat messages, text encrypted, at most 12 per chat (only when switched on) | Database (`gw_chat_history`) and a memory write queue | 25 hours at most; the queue holds a message for about a second |
| Human takeover pauses and ids of messages the gateway sent | Memory and database (`gw_chat_pauses`) | 25 hours at most; a row is removed as soon as its pause ends |
| Self-chat commands: ids already handled, command times, numbered lists | Memory only | 10 minutes to 1 hour; cleared by the sweep |
| Messages the gateway sent (content only, never file bytes, at most 50 per chat, 200 chats, 3000 in all) and the retry request counters | Memory only | 25 hours; cleared by the sweep |
| View once items (only when switched on): encrypted file, thumbnail and record (`gw_viewonce`) | Disk or your S3 bucket, and database | 24 hours after the item was sent; the record is swept at 25 hours as a backstop |
| Records of files in your S3 bucket (`gw_s3_objects`), only when S3 storage is on | Database | Until the file's expiry, at most 30 days (declared exception, see below) |
| Short caches and counters (groups list, privacy setting, device list, decrypted secret, rate limits, login attempts) | Memory | 1 minute to 25 hours |

**Declared exceptions**

| Item | Why it is kept |
|---|---|
| Connection configuration and settings (`gw_connections`, `gw_meta`, `gw_auth_state`, `gw_leases`) | Settings and configuration. `gw_auth_state` is the encrypted WhatsApp login, and deleting it would log the number out. |
| Known senders list (inside `gw_safety_state`) | Saved so people who wrote to this number are not treated as strangers after a restart. Up to 5000 numbers per connection. No message time older than 25 hours is kept: older times are replaced by a plain "known" mark. |
| Contacts, chats and phone number pairs | Address book data, not events. Memory only, never written to the database, limited by count and rebuilt from WhatsApp after a restart. |
| Media files in your S3 bucket and their records (`gw_s3_objects`) | Only when you switch S3 storage on. Each file is deleted from the bucket at its expiry, after the days you chose (never more than 30), and the total stays under the space you chose. The bucket is yours; the gateway keeps one row per file and no content. |
| Secrets registered for hiding in logs | Needed while the process runs. Never written anywhere. |

---

## 11. API reference

### Send

Every send goes through the [safety engine](#8-ban-protection) and can answer `200`, `202`, `409`, `422` or `429`. All send routes accept an optional [`Idempotency-Key`](#sending-twice-by-accident).

| Method | Endpoint | Body fields |
|---|---|---|
| POST | `/send/text` | `to`, `text`, `quotedMessageId?` |
| POST | `/send/image` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
| POST | `/send/video` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
| POST | `/send/audio` | `to`, `file` or `url`, `ptt?`, `quotedMessageId?`. With `ptt=true` (voice note) the file must be Ogg Opus. Anything else is refused with a clear error, because the gateway does not convert audio. |
| POST | `/send/document` | `to`, `file` or `url`, `filename?`, `mimetype?`, `caption?`, `quotedMessageId?` |
| POST | `/send/reaction` | `to`, `messageId`, `emoji` (empty string removes) |
| POST | `/send/location` | `to`, `latitude`, `longitude`, `name?`, `address?` |
| POST | `/send/contact` | `to`, `contactName`, `contactPhone` |
| POST | `/send/poll` | `to`, `question`, `options` (2 to 12), `multiSelect?` |
| POST | `/send/typing` | `to`, `duration?` (ms, max 10000). Explicit presence update. |
| POST | `/send/read` | `chatId`, `messageId`, `participant?`. Explicit read receipt. |

Media can be sent as a multipart upload (`file` field) or as JSON with a `url` field.

Every send route that carries a message or reaction (everything except `/send/typing` and `/send/read`) also accepts an optional `ignorePause` (true or false). It lets the send through to a paused chat or a human-only number. It is for deliberate sends by the owner and is not for bots. See [Human takeover](#human-takeover).

### Chats

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/chats` | `?limit=50&offset=0` |
| GET | `/chats/overview` | Chat list with names, previews, unread count and pinned, muted, archived flags. `?filter=all\|direct\|groups\|archived&search=&limit=&offset=` |
| GET | `/chats/:chatId` | Single chat from the in-memory store |
| GET | `/chats/:chatId/messages` | `?limit=20` (last messages from memory) |
| GET | `/chats/:chatId/conversation` | `?limit=50`. Plain messages, oldest first, reactions folded in, media described (type, name, size) |
| POST | `/chats/:chatId/messages/:messageId/media` | Downloads that received file now and answers with a signed link valid for a few minutes (the file is deleted after 7 minutes) |
| POST | `/chats/:chatId/read` | Body `{ messageId }`. Explicit read receipt. |
| PUT | `/chats/:chatId/archive` | Body `{ archive: true }` |
| PUT | `/chats/:chatId/mute` | Body `{ mute: true, muteEndTime? }` |
| PUT | `/chats/:chatId/pin` | Body `{ pin: true }` |
| DELETE | `/chats/:chatId` | Delete chat |

The in-memory store keeps contacts, chats, recent messages and received statuses per connection, bounded with eviction. It is rebuilt from WhatsApp events after a restart.

### Contacts

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/contacts` | `?limit=100&offset=0&search=name` (from the store) |
| GET | `/contacts/blocklist` | Counted as a lookup |
| GET | `/contacts/:jid` | Single contact from the store |
| GET | `/contacts/:jid/profilepic` | `{ profilePicUrl }`. Counted as a lookup. |
| GET | `/contacts/:jid/status` | About text. Counted as a lookup. |
| GET | `/contacts/:jid/exists` | Whether the number is on WhatsApp. Counted as a number check (60 per hour at the ceiling). |
| POST | `/contacts/:jid/block` | Body `{ block: true }` |

### Groups

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/groups` | The groups this connection belongs to, with the connection's own role in each (`role`: member, admin or superadmin). Cached for 5 minutes; `?refresh=1` forces a refresh, which counts as one lookup. |
| POST | `/groups` | Body `{ subject, participants: ["jid", ...] }`. Counts against groups created per day. |
| GET | `/groups/:groupId` | Full group metadata. Counted as a lookup. |
| PUT | `/groups/:groupId/subject` | Body `{ subject }` |
| PUT | `/groups/:groupId/description` | Body `{ description }` |
| POST | `/groups/:groupId/participants` | Body `{ participants, action: "add" \| "remove" \| "promote" \| "demote" }`. Each added or removed participant counts against the daily limit. |
| GET | `/groups/:groupId/invite` | Invite link |
| DELETE | `/groups/:groupId/invite` | Revokes the invite link |
| PUT | `/groups/:groupId/settings` | `{ setting: "announcement" \| "not_announcement" \| "locked" \| "unlocked" }` |
| DELETE | `/groups/:groupId/leave` | Leave the group |

### Status (stories)

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/status/text` | Body `{ text, backgroundColor?, font? }` |
| POST | `/status/image` | `file` (multipart) or `url`, optional `caption` |
| POST | `/status/video` | `file` (multipart) or `url`, optional `caption` |
| POST | `/status/view` | Body `{ messageId, participant }`. Marks a status as seen. |
| POST | `/status/react` | Body `{ statusOwnerJid, messageId, emoji }` |
| POST | `/status/like` | Body `{ statusOwnerJid, messageId }` |
| POST | `/status/reply` | Body `{ statusOwnerJid, messageId, text }` |
| GET | `/status/received` | Statuses received by this connection, newest first (`?limit=50`, in memory, bounded) |
| POST | `/status/received/:messageId/media` | Downloads that status file now and answers with a signed link valid for a few minutes |
| GET | `/status/privacy` | Whether read receipts are on |
| POST | `/status/privacy/read-receipts` | Body `{ enabled }` |

A status post is only delivered to the people it is addressed to. The gateway addresses it to the connection's known contacts and chats (recent chats first, at most 1000). If the connection does not know any contact yet, posting answers `409` instead of posting to nobody. Wait a minute after connecting. Views, reactions and likes need WhatsApp's account-wide Read Receipts setting to be on. With it off the call succeeds but the response carries a `warning`, because WhatsApp then never shows the view to the owner.

Posts, views and interactions (likes, reactions and replies together) each have their own daily limit. The daily limits are a rolling 24 hours, not a calendar day, so a bar does not reset at midnight: it frees up as the oldest actions pass 24 hours. A status view that fails, or that the auto status feature skips at the last moment (deleted, outside the active hours, switched off), is not counted. The dashboard bars are labelled "in the last 24 hours"; the Auto status tab's "Viewed today" counts calendar-day views, so the two can differ.

### Automatic status viewing and liking

Off for every connection until you switch it on (dashboard: Connections, open a connection, Auto status tab). It views the statuses of your contacts some time after they post, and sometimes likes them, so it looks like a person casually watching.

| Setting | Default | Range |
|---|---|---|
| `autoView` | off | on or off |
| `autoLike` | off | on or off; only works while `autoView` is on |
| `likeChance` | 20 | 0 to 40 percent |
| `maxDelayMinutes` | 120 | 15 to 360 (the shortest delay is fixed at 10 minutes) |
| `activeStartHour`, `activeEndHour` | 7 and 23 | start 0 to 23, end 1 to 24, at least 2 hours; a start after the end wraps over midnight |
| `timezone` | UTC (the dashboard fills in the browser's timezone when first switched on) | any IANA name, for example `Africa/Nairobi` |
| `ignore` | empty | phone numbers whose statuses are never viewed or liked |

Hard ceilings in `src/safety/constants.js` (`AUTO_STATUS`), which no setting can raise: like chance 40 percent, no view earlier than 10 minutes after the post, 300 automatic views and 30 automatic likes per 24 hours, 40 views per hour. The safety engine's own status limits still apply on top.

How it behaves:

- Each status is viewed at its own random time between 10 minutes and the longest delay after it was posted.
- One status at a time, one view call each, with a random 30 to 180 second gap between any two views. The same person's statuses go in posted order. The order across people is shuffled.
- A deleted status is never viewed. Its pending view and like are cancelled when the deletion arrives, and it is checked again right before the view is sent. Statuses older than 23 hours, your own statuses, ignored numbers and non-post messages are skipped.
- Outside the active hours nothing is viewed or liked. Items move to a random time shortly after the next window opens.
- After downtime, a pause, a reconnect or a restart, overdue items get new random times in a spread, never a burst.
- Every view and like goes through the safety engine at the lowest priority, behind replies and manual actions. If the engine slows down or pauses the connection, the feature waits.
- Read receipts are never changed. While they are off on the account, views and likes would not be visible to the other person (turning them on also turns on blue ticks in chats), so the feature stays inactive and the summary and dashboard say why.
- A like only follows a successful automatic view, is rolled once per viewed status, is sent 20 to 120 seconds after the view, only while still within the active hours, and at most one per person per 24 hours.
- Failed views are retried 3 times with growing delays (about 1, 5 and 20 minutes), then marked failed, without holding up the others.
- The schedule is stored in the table `gw_auto_status` for 25 hours at most (counted from when the status was posted), survives restarts and redeploys, and only the instance that holds the connection's lease runs it.

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/autostatus/settings` | Current settings and the hard ceilings |
| PUT | `/autostatus/settings` | Any of the settings above; unknown keys and out-of-range values are refused with `400` |
| GET | `/autostatus/summary` | `active`, `reason` (`off`, `read_receipts_off`, `paused`, `not_connected`, `outside_hours`), `today` (views, likes, skipped, failed), `pending`, `nextActionAt`, `readReceipts` |
| GET | `/autostatus/recent` | Recent automatic actions, newest first (`?limit=50`, at most 200) |

### Message batching

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/batching/settings` | Current settings (`enabled`, `quietSeconds`, `maxHoldSeconds`) and the hard ceilings |
| PUT | `/batching/settings` | Any of the settings above; unknown keys, out-of-range values and a maximum hold lower than the quiet time are refused with `400` |

See [Message batching and the `batch` object](#message-batching-and-the-batch-object) for what it does.

### Human takeover

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/takeover/settings` | Current settings (`enabled`, `pauseMinutes`, `humanOnly`) and the hard ceilings |
| PUT | `/takeover/settings` | Any of the settings above; unknown keys and out-of-range values are refused with `400`. `humanOnly` replaces the whole list (up to 200 numbers) |
| GET | `/takeover/paused` | Chats paused now: `chatId`, `phone`, `endsAt`, `updatedAt`, `reason` |
| POST | `/takeover/pause` | `chatId`, `minutes?` (5 to 1440). Pauses one private chat by hand. `409` while takeover is off |
| POST | `/takeover/resume` | `chatId`. Returns `{ "success": true, "resumed": true or false }` |

See [Human takeover](#human-takeover) for what it does.

### Chat history

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/history?chat=...&limit=...` | The last messages of one personal chat, oldest first. `chat` is a phone number or a personal WhatsApp id, `limit` 1 to 12. `found: false` with a note when there is nothing, when the feature is off or the number is human only. `400` for a group or the own number |
| DELETE | `/history?chat=...` | Deletes the stored history of one chat. Without `chat` it deletes everything stored for the connection |
| GET | `/history/settings` | The switch (`enabled`), the hard limits and how many chats and messages are stored now |
| PUT | `/history/settings` | `enabled`. Switching off deletes the stored history at once |

See [Chat history](#chat-history) for what it does.

### View once

| Method | Path | What it does |
|---|---|---|
| GET | `/viewonce/settings` | `enabled`, `keepHours` (24) and the limits |
| PUT | `/viewonce/settings` | `enabled` (true or false) |
| GET | `/viewonce?kind=image&limit=100` | The kept items, newest first. `kind` is `image`, `video` or `audio` (optional). Each item has `id`, `kind`, `mimetype`, `size`, `caption`, `sender` (`name`, `phone`, `jid`), `chat` (`isGroup`, `name`: the group name, or "Private chat"), `sentAt`, `expiresAt` |
| GET | `/viewonce/:id/thumb` | The thumbnail (JPEG), when there is one |
| GET | `/viewonce/:id/file` | The file. Add `?download=1` to save it. Range requests work for video |
| DELETE | `/viewonce/:id` | Delete one item now |
| DELETE | `/viewonce` | Delete every item of the connection now |

All are also under `/sessions/:name/viewonce` for the dashboard login. See [View once](#view-once) for what it does.

### Self-chat commands

| Method | Path | What it does |
|---|---|---|
| GET | `/selfcmd/settings` | The settings (`enabled`, `marker`), the hard limits (marker length, commands per hour, replies per day) and the command list with aliases, usage and examples |
| PUT | `/selfcmd/settings` | `enabled` (true or false) and `marker` (2 to 12 characters, no spaces, not only letters or digits). Unknown keys are refused |

See [Self-chat commands](#self-chat-commands) for what it does.

### Session repair

| Method | Path | What it does |
|---|---|---|
| POST | `/session-repair` | Body `{"chat": "254712345678"}`. Deletes only the stored Signal session and the cached device list for that one contact (its phone number and lid forms). Never touches credentials, identity keys, pre-keys or any other contact. Answers `sessionsRemoved`, `deviceListCleared` and a note. One repair per connection every 3 seconds (429 after that) |

`GET /safety` now also returns `retries` (`retriesReceived`, `retriesUnanswered`, `sentMessagesKept`, `windowHours`). See [Sent messages and retries](#sent-messages-and-retries).

### Connection and delivery log

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/health` | Public. Always 200 once up; includes the database state. |
| GET | `/session` | Info for the connection the key belongs to |
| POST | `/session/logout` | Unlinks the connection from WhatsApp. Link it again from the dashboard. |
| POST | `/session/reconnect` | Reconnects a connection that stopped on purpose (for example replaced by another session) |
| GET | `/deliveries` | `?limit=50`. The last webhook delivery attempts, newest first. Memory only, 25 hours at most, never message content. |

### Global settings (dashboard login only)

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/settings` | Current values, allowed ranges, the fixed media retention (7 minutes, unless S3 storage is on) and the notices the dashboard shows |
| GET | `/settings/s3` | The S3 storage settings (never the secret), the hard ceilings and the space used |
| PUT | `/settings/s3` | Change S3 settings: `enabled`, `endpoint`, `region`, `bucket`, `accessKeyId`, `secretAccessKey` (blank keeps the saved one), `publicUrl`, `forcePathStyle`, `maxFileMb`, `retentionDays`, `maxTotalMb`. Values above the hard ceilings are refused. The bucket, endpoint and region cannot change while files are stored (409) |
| POST | `/settings/s3/test` | Writes, reads back and deletes a small file using the given settings (or the saved ones). Answers with a plain reason when it fails |
| DELETE | `/settings/s3` | Removes the saved credentials. Refused (409) while files are stored |
| PUT | `/settings` | Body `{ maxConnections?, maxMediaMb?, webhookRetries? }`. Values outside the ranges are refused. |
| GET | `/settings/retention` | Read-only inventory of everything stored: where it lives, its maximum age, and whether it is a declared exception |
| GET | `/settings/safety-limits` | The built-in safety limits (the same content as `/safety/limits`, without needing a connection). Used by the Safety guide. |

### Managing connections (dashboard login only)

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/sessions` | List connections |
| POST | `/sessions` | Create. Body `{ name, webhookUrl?, settings? }`. Returns the API key and signing secret once. |
| PUT | `/sessions/:name` | Body `{ webhookUrl?, settings?: { events?, downloadMedia?, maxMediaMb?, limitScale?, webhookRetryMinutes? } }` |
| POST | `/sessions/:name/rotate-key` | New API key, shown once |
| POST | `/sessions/:name/rotate-secret` | New webhook signing secret, shown once |
| POST | `/sessions/:name/webhook-test` | Sends one signed test event to the saved webhook URL now. Returns `{ ok, status?, ms, error? }`. |
| DELETE | `/sessions/:name` | Remove the connection |
| POST | `/sessions/:name/pair/code` | Body `{ phone }`. Returns a pairing code. |

---

## 12. n8n examples

**Auto-reply when someone texts "invoice":**

```text
Webhook Trigger (ADVIX-MD posts here)
  IF  data.text  contains  "invoice"
    HTTP Request
      POST  https://your-service.onrender.com/send/text
      Header:  X-API-Key: <that connection's key>
      Header:  Idempotency-Key: {{ $json.data.messageId }}
      Body:    { "to": "{{ $json.data.chatId }}", "text": "Hi! Your invoice is ready." }
```

Using the incoming message id as the idempotency key means a retried workflow run never sends the reply twice.

**Send a PDF:** `POST /send/document` with `{ "to": "254712345678", "url": "https://yoursite.com/invoice-001.pdf", "filename": "Invoice-001.pdf", "mimetype": "application/pdf" }`.

**Voice note:** `POST /send/audio` as multipart with `file`, `to` and `ptt=true`. The file must be Ogg Opus (`.ogg`). WhatsApp accepts any other format and returns a message id, but the phone never shows it, so the gateway refuses it. Convert before sending, for example: `ffmpeg -i in.mp3 -c:a libopus -b:a 32k -ar 48000 -ac 1 out.ogg`.

**Track delivery:** trigger on `message.status` and switch on `data.status` (`delivered`, `read`, `played`).

**Handle a queued send:** if the response has `queued: true`, wait for the `send.completed` or `send.failed` webhook event carrying the same `queueId`.

**Handle a delayed event:** if the body has `delayed: true`, the event was held back by a retry. `ageSeconds` says by how long.

---

## 13. Phone number format

Every `to` and `phone` field wants country code plus number, digits only, no `+`, no leading `0`. A full JID also works.

| Type | Format |
|---|---|
| Individual | `254712345678@s.whatsapp.net` (or just `254712345678`) |
| Group | `XXXXXXXXXX-XXXXXXXXXX@g.us` |
| Status broadcast | `status@broadcast` (handled internally) |

| What you type | Result |
|---|---|
| `254712345678` | Correct |
| `0712345678` | Rejected: that is the local dial format |
| `+254712345678` | Rejected: drop the `+` |
| `254 712 345 678` | Rejected: no spaces |

Take the number as you would save it with a country code, then delete the `+`. A leading `0` used for domestic dialing is replaced by the country code, not kept: Kenya's `0712345678` becomes `254712345678`.

---

## 14. What changed by version

| Version | Changes | Database |
|---|---|---|
| **1.6.1** | View once page: optional capture of view once photos, videos and voice notes (off by default, per connection), kept encrypted for 24 hours after they were sent, then deleted for good. Dashboard page with a thumbnail grid, sender, group or private chat, preview, download and delete; stored on the disk or, when S3 storage is on, in your bucket. The dashboard's security policy gains `media-src 'self'` so the video and voice players work. No new dependency. | New table `gw_viewonce` (additive, created automatically). |
| **1.6.0** | Optional S3 storage for media (off by default), configured in the dashboard Settings (admin login only). Downloaded media goes to your own S3 compatible bucket and its link lasts for the days you choose, with hard ceilings of 25 MB per file, 30 days and 5000 MB in total. Falls back to the normal 7 minute link whenever S3 is off, full, unreachable or the file is too large. Expired files are deleted from the bucket automatically. No new dependency. | New table `gw_s3_objects` (additive, created automatically). |
| **1.5.5** | Fix release for "Waiting for this message" on messages the gateway sends. Sent messages are kept (content only, 25 hours) so WhatsApp retry requests can be answered. Libsignal session objects are filtered out of the logs. The device list cache expires after 5 minutes. Self-chat replies use the phone number address. New `POST /session-repair` per contact and a button in the Conversations tab. Retry counters in `GET /safety` and in the Overview tab. | None. No new column or table. |
| **1.5.4** | Optional self-chat commands per connection (off by default): control the gateway by writing a command that starts with a marker (`!!` by default) in your own "Message yourself" chat. Commands: help, status, pause, resume, paused, humanonly, autostatus, batching, takeover. Replies are plain text with their own limit of 60 per day. `GET` and `PUT /selfcmd/settings`, and a Self-chat commands card in the Conversations tab. | New column `self_commands` on `gw_connections` (additive, created automatically). No new table. |
| **1.5.3** | Optional chat history per connection (off by default): the last 12 messages of each personal chat are kept for 25 hours, text encrypted, and read through `GET /history` (for example as an n8n AI agent tool). `DELETE /history`, `GET` and `PUT /history/settings`, and a Chat history card in the Conversations tab. | New column `chat_history` on `gw_connections` and new table `gw_chat_history` (both additive, created automatically). |
| **1.5.2** | Optional human takeover per connection (off by default): a reply from your own phone pauses the bot in that chat, with a human-only number list, `409` refusals (`chat_paused`, `human_only`), `ignorePause` on send routes, `chat.paused` and `chat.resumed` events (off by default), a Human takeover card and a paused chats list in the Conversations tab, and `/takeover` routes. Fix: failed or skipped status views no longer count toward the daily status view limit. | New column `takeover` on `gw_connections` and new table `gw_chat_pauses` (both additive, created automatically). |
| **1.5.1** | Optional message batching per connection (off by default): text messages from one person in a direct chat are combined into one `message.received` event with a `batch` object. New Conversations tab in the dashboard, `GET` and `PUT /batching/settings`. | New column `batching` on `gw_connections` (additive, default empty meaning off). No new table. |
| **1.5.0** | Webhook delivery rules (404 and 410 drop at once, retry window of 0 to 5 minutes, oldest first replay with `delayed` and `ageSeconds`, delivery log at `GET /deliveries`). Central retention registry with an hourly sweep and `GET /settings/retention`. Cold outreach replaces first contact (saved contacts and chats are not cold, no second message until a reply, tighter cap for group-only numbers, `GET /safety/classify/:jid`). Idempotency keys on send routes. | None. New settings key `webhookRetryMinutes` inside the existing `settings` column. |
| 1.4.1 | Voice notes: the gateway checks for Ogg Opus and sets the right mimetype, and refuses other voice note formats with a clear error. | None. |
| 1.4.0 | Phone first dashboard for chats, contacts, groups and status with the safety result shown on every action. | None. |
| 1.3.0 | Global settings stored in the database, the dashboard design system, safety guide. | None. Uses `gw_meta`. |
| 1.2.2 | Daily limits for automatic status actions survive restarts. | Table `gw_auto_actions`. |
| 1.2.1 | Automatic status viewing and liking (off by default). | Table `gw_auto_status`, column `auto_status` on `gw_connections`. |
| 1.2.0 | Ban protection: per-connection safety engine, warm-up limits, pacing and queue. A more reliable webhook queue, fixes for status handling and offline messages. | Table `gw_safety_state`. |

---

## Security notes

Logs written before version 1.5.5 may contain ephemeral Signal session keys printed by the encryption library. They are not account credentials, but treat old logs as sensitive and let them age out.

---

## Design principles

Simple (many numbers, one gateway, no bloat). Disk-free (nothing important lives on disk). Link-durable (encrypted Postgres storage so links survive redeploys). Careful (limits that protect the number without making automation impractical). Lightweight (the gateway sends and receives, it does not convert media). Free-tier friendly (Render, Aiven, Supabase).

Open a GitHub issue or discussion for questions and ideas.
