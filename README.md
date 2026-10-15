# ADVIX-MD

A self-hosted WhatsApp to HTTP gateway built on Node, Express and Baileys. Every WhatsApp number is a separate connection with its own API key, webhook URL, signing secret and settings, all managed from a dashboard. Inbound events become signed webhook calls; outbound actions are plain HTTP requests. Built for n8n, works with anything that speaks HTTP.

Version 1.2.1 adds automatic status viewing and liking (off by default, switched on per connection). Version 1.2.0 added ban protection (a per-connection safety engine with warm-up limits, human-like pacing and a queue), a more reliable webhook delivery queue, and fixes for status handling and offline messages.

Contents: [Deploy on Render](#deploy-on-render) | [Database](#database-setup) | [Environment variables](#environment-variables) | [Add a connection](#add-and-link-a-connection) | [Authentication](#authentication) | [Ban protection](#ban-protection) | [API reference](#api-reference) | [Webhooks](#webhooks) | [Phone number format](#phone-number-format)

---

## Deploy on Render

1. Create a Postgres database (Supabase or Aiven free tier both work, see [Database setup](#database-setup)) and copy its connection string.
2. Push this repository to GitHub. In Render choose New, Web Service, and select it.
3. Set Build command `npm install`, Start command `node index.js`, and Health check path `/health`.
4. Under Environment add the variables from the [table below](#environment-variables). At minimum: `DATABASE_URL`, `ENCRYPTION_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `BASE_URL`.
5. Deploy. The service starts listening immediately and connects to the database in the background, so the deploy goes green even if the database is slow. If the database cannot be reached, `GET /health` still returns 200 and shows the exact state, and the dashboard shows a banner with the reason.
6. Open `<BASE_URL>/dashboard` (or `<BASE_URL>/<ADMIN_PATH>/dashboard` if you set `ADMIN_PATH`), sign in, and [add your first connection](#add-and-link-a-connection).

No persistent disk is needed. Everything that must survive a redeploy lives in Postgres.

**Redeploys.** Render runs the old and new instance side by side for a short while. Each connection has a lease in the database, and only the instance holding it runs that WhatsApp socket, so the two never fight over an account. On shutdown the old instance closes sockets without logging out, saves the safety counters and releases its leases. The new instance reconnects every linked connection by itself, with its existing credentials and no re-pairing. To avoid looking like a mass reconnect from one address, the first connection reconnects at once and the others follow with random 20 to 60 second gaps.

The public root path `/` serves the landing page. The interface uses the system font stack and inline icons only; nothing is loaded from other sites except the optional Buy Me A Coffee widget on the dashboard. It does not link to the login page or the dashboard.

---

## Database setup

The tables (`gw_` prefix) are created automatically on boot inside one transaction guarded by a Postgres advisory lock. There is no SQL to run by hand. Every change in a new version is additive (new tables and columns only). Version 1.2.0 added the table `gw_safety_state`. Version 1.2.1 adds the table `gw_auto_status` and one column, `auto_status`, on `gw_connections` (empty by default, which means everything off). Version 1.2.2 adds the small table `gw_auto_actions` (a ledger of views and likes used for the daily limits). Version 1.3.0 adds no tables; the global settings are stored in the existing `gw_meta` table.

TLS is controlled only by `DATABASE_SSL`. Any `sslmode=` in the connection string is removed, because it would silently override the setting.

### Supabase

Do not use the "Direct connection" host (`db.<ref>.supabase.co`): it only works over IPv6 and Render has no IPv6. Use the pooler:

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

The real error code and message are written to the Render logs on every failed attempt (the connection string never is), and the short reason is shown in the dashboard banner and in `GET /health`.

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

These are the only variables the app reads. Versions 1.2.0 and 1.2.1 did not add, rename or remove any.

| Variable | Required | What it does |
|---|:---:|---|
| `DATABASE_URL` | yes | Postgres connection string. |
| `DATABASE_SSL` | no | `require` (default: encrypted, not verified), `verify` (verified, uses `DATABASE_CA_CERT` if set), or `off`. |
| `DATABASE_CA_CERT` | no | Provider CA certificate (PEM) for `DATABASE_SSL=verify`. |
| `ENCRYPTION_KEY` | yes | Encrypts credentials and webhook secrets, and signs the admin login cookie. Refuses to start if missing or weak. Never change it after first use. |
| `ADMIN_USERNAME` | yes | Dashboard login. |
| `ADMIN_PASSWORD` | yes | Dashboard login. Use 12 or more characters; a short or weak one only produces a warning in the logs. |
| `ADMIN_PATH` | no | Hides the login page and dashboard under a path of your choice, for example `my-private-area`, giving `<BASE_URL>/my-private-area/login`. Leave empty for the plain `/login` and `/dashboard`. |
| `BASE_URL` | yes | Public URL of this service, used for media links. |
| `MAX_CONNECTIONS` | no | Maximum number of WhatsApp connections. Default `3`. |
| `PORT` | no | Default `3000` (Render sets it). |
| `LOG_LEVEL` | no | `warn` (default), `error`, `info` or `debug`. Secrets are never logged. |

The ban protection limits are not environment variables on purpose: they are fixed in `src/safety/constants.js` and cannot be raised.

### Generating secrets

`ENCRYPTION_KEY` (64 hex characters): `openssl rand -hex 32`, or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Store a copy somewhere safe. If it is lost, existing links cannot be recovered and every connection must be linked again.

`ADMIN_PASSWORD`: any long random string, for example `openssl rand -base64 24`.

---

## Add and link a connection

1. Open the dashboard and sign in.
2. On the Connections screen press Add connection. Step 1: enter a name (for example `main`) and, optionally, your n8n webhook URL.
3. Step 2 shows the API key and webhook signing secret once. Copy both, tick the box to confirm, and continue. New ones can be issued later from the connection's Webhook and keys tab (Rotate).
4. Step 3: enter the phone number with country code (digits only, no plus sign) and press Get pairing code.
5. On the phone: WhatsApp, Settings, Linked Devices, Link a Device, "Link with phone number instead", and enter the code.
6. The screen switches to Connected. The link is stored encrypted in the database and survives redeploys.
7. Open the connection and use the Webhook and keys tab to choose which events are forwarded (presence and contact updates are off by default), whether inbound media is downloaded, and the maximum file size (default 20 MB, never more than 50 MB).

The dashboard has these places: Connections (the list and the detail page with Overview, Webhook and keys, Activity, Auto status and Danger zone tabs), Chats, Contacts, Groups, Status, API reference, Safety guide, Settings, and Account. Chats, Contacts, Groups and Status act on one connection at a time, chosen with the switcher in the top bar (the choice is kept in the page address and in the browser). They show a button to the right place when no connection exists or the chosen one is not connected. Every send shows its safety result in plain words (sent, queued with the reason and wait, or refused with the reason and retry time), and usage bars show the limits. History is limited to what arrived since the connection started. The API reference page lists every route with copyable curl and n8n examples, and the Safety guide reads its numbers from the server. Settings holds the global values stored in the database: the maximum number of connections (1 to 50, the `MAX_CONNECTIONS` variable is only the starting value), the largest media file any connection may accept (1 to 50 MB) and the webhook retry count (1 to 10). Account shows who is signed in and when the 6 hour session ends.

A number that has just been linked starts its [warm-up](#warm-up-by-connection-age) from day 1. Reconnecting an already linked number never restarts it.

To call the API for a connection, send its key: `X-API-Key: <key>`. The key identifies the connection, so paths such as `/send/text` need no connection name.

### Admin login

- Credentials are the plain `ADMIN_USERNAME` and `ADMIN_PASSWORD` variables. The password is hashed at startup (scrypt) and compared in constant time.
- A login lasts exactly 6 hours and activity does not extend it. The cookie is `HttpOnly`, `Secure` and `SameSite=Strict`.
- Changing `ADMIN_PASSWORD` or `ENCRYPTION_KEY` signs every device out.
- Each client address may fail 5 times and is then locked out for 15 minutes. Many failures across addresses slow every attempt progressively.
- With `ADMIN_PATH` set, the login page, dashboard, their files and the sign-in API live under that path and `/login` and `/dashboard` do not exist.

---

## Authentication

| Caller | How it identifies the connection |
|---|---|
| Your workflows | `X-API-Key: <that connection's key>` header on `/send/...`, `/chats/...`, `/status/...`, `/safety/...` and so on. Keys in the query string are not accepted. |
| The dashboard | Admin login cookie, naming the connection in the path: `/sessions/<name>/send/text`, and so on. |

A key can only act on its own connection (another connection's name returns 403). `GET /health` is public and always returns 200 once the server is up:

```json
{ "success": true, "status": "ok", "database": { "state": "ready", "reason": null, "latencyMs": 12, "slow": false } }
```

---

## Ban protection

Every outbound action that can get a number restricted passes through a per-connection safety engine (`src/safety`). It is built for automation: replying to people who message the number is low risk and allowed in volume. It only stops the patterns that actually get numbers restricted: sudden volume from a new number, mass cold messaging, bursts, the same text to many strangers, and bulk lookups or group actions.

Limits are per connection, never shared. The limits are hard ceilings in code. They cannot be raised by an environment variable or from the dashboard. A connection can only lower them with its `limitScale` setting (`PUT /sessions/<name>` with `{ "settings": { "limitScale": 0.5 } }`, range 0.1 to 1).

Read the real numbers from a running service: `GET /safety/limits`.

### Warm-up by connection age

Age is the time since the connection was first linked. After day 21 the ceiling applies for good. A connection linked for more than 21 days, or one with no recorded link time (linked before this version), gets the ceiling at once.

| Connection age | All messages per day | First contact messages per day |
|---|---:|---:|
| Days 1 to 3 | 200 | 10 |
| Days 4 to 7 | 400 | 20 |
| Days 8 to 14 | 700 | 40 |
| Days 15 to 21 | 1000 | 60 |
| After day 21 (ceiling) | 1500 | 100 |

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

### First contact and replies

First contact means messaging a number that has never messaged this connection. It is the highest risk action, so it has its own small daily cap, slower pacing, and a registration check. Replying to someone who messaged in the last 24 hours is low risk: it is not first contact and only counts towards the overall message limits. People who have messaged the connection at any time are not first contact either. Conversations that already existed in WhatsApp when the service saw them count as known.

Before a first contact message the number is checked against WhatsApp (cached for 5 days if registered, 6 hours if not). A number that is not registered is refused with `422` and the rule `number_not_on_whatsapp`, and the message is not counted.

### Human-like timing

- Between messages: a random 1.5 to 5 seconds when replying to someone who messaged in the last 24 hours, 3 to 10 seconds to people who messaged before, and a random 8 to 25 seconds between first contact messages. Reactions and status actions use 1 to 3 seconds, group actions 3 to 8 seconds.
- Before each text send the connection shows typing for a time proportional to the message length (with random variation), then stops typing and sends.
- Sends never go out at perfectly regular intervals.
- The connection is never marked online on connect. Presence updates and read receipts are only ever sent when an API call explicitly asks for them (`/send/typing`, `/send/read`, `/chats/:id/read`, `/status/view`). Automatic read receipts are impossible by construction.

### Duplicates and bulk

- The exact same message to the same recipient within 60 seconds is refused (`duplicate_message`).
- The same text to more than 5 different first contact recipients within an hour is stopped (`identical_bulk_message`). Vary the text or wait.

### Queue, 202 and 429

When a send cannot go out right now it is queued (bounded, per connection). A queued item older than 30 minutes is dropped.

| Answer | When | What you get |
|---|---|---|
| `200` | The action finished within about 25 seconds | The normal success body, for example `{ "success": true, "messageId": "..." }` |
| `202` | It is still waiting after about 25 seconds, or the wait is clearly longer | `{ "success": true, "queued": true, "status": "queued", "queueId": "...", "rule": "...", "reason": "...", "estimatedWaitSeconds": 40 }`. The outcome arrives as a `send.completed` or `send.failed` webhook event. |
| `429` with `Retry-After` | A daily limit is used up, the queue is full, a duplicate or bulk rule applies, or the connection is in a protected pause | `{ "success": false, "error": "...", "rule": "daily_message_limit", "retryAfterSeconds": 3600, "limit": 1500, "used": 1500 }` |
| `422` | The number is not on WhatsApp, or one request needs more than the daily limit allows | `{ "success": false, "error": "...", "rule": "number_not_on_whatsapp" }` |

Every `rule` value: `daily_message_limit`, `first_contact_daily_limit`, `reaction_daily_limit`, `status_post_daily_limit`, `status_view_daily_limit`, `status_interaction_daily_limit`, `group_create_daily_limit`, `group_add_daily_limit`, `group_remove_daily_limit`, `number_check_hourly_limit`, `lookup_daily_limit`, `queue_full`, `duplicate_message`, `identical_bulk_message`, `number_not_on_whatsapp`, `protected_pause`. In a `202` the `rule` explains the delay: `pacing`, `first_contact_pacing`, `queue_position`, `minute_message_limit`, `hourly_message_limit`, `number_check_hourly_limit`, `waiting_for_connection`, `health_slowdown`.

### Health, slowdown and protected pause

The engine watches each connection: the failure rate over the last 50 sends (above about 15 percent slows it down), repeated rejected sends, repeated disconnects in a short time, a very low reply ratio once at least 20 first contacts have been made that day, and any forbidden or logged-out reason from WhatsApp.

- Warning signs increase the delays (health rating `caution`). Normal use, including steady automatic replies, never triggers this.
- Serious signs start a protected pause of a few hours (health rating `protected_pause`): a failure rate above 40 percent, 10 rejected sends in a row, 6 disconnects in 10 minutes, or a forbidden or logged-out disconnect (24 hours). During a pause sends are refused with `429` and `Retry-After`, a `connection.paused` webhook event is sent, and `connection.resumed` when it ends.
- A forbidden (403) disconnect stops all reconnecting for that connection immediately.
- Reconnects use exponential backoff with random jitter and never a tight loop. There is no automatic reconnect after logged out, forbidden or connection replaced. After "connection replaced" call `POST /session/reconnect` (or redeploy).

### Safety routes

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/safety` | Today's usage against the limits for every action type, the warm-up stage and when the ceiling next rises, the health rating (`good`, `caution`, `protected_pause`) with a plain sentence, the end of any pause, and the queue length |
| GET | `/safety/limits` | The constants themselves: ceilings, warm-up schedule, pacing ranges, thresholds |
| GET | `/safety/queue/:queueId` | State of a queued or recently finished action |
| GET | `/activity` | Recent events for the connection (connected, disconnected, paused, resumed, failed send, message sent), newest first |

### Webhook events from the safety engine

`send.completed` (`queueId`, `action`, `to`, `messageId`), `send.failed` (`queueId`, `action`, `to`, `error`, `rule`), `connection.paused` (`reason`, `code`, `pausedAt`, `resumesAt`) and `connection.resumed`. These are always delivered to a connection that has a webhook URL, whatever its event filter says.

---

## API reference

### Send

Every send goes through the [safety engine](#ban-protection) and can answer `200`, `202`, `422` or `429`.

| Method | Endpoint | Body fields |
|---|---|---|
| POST | `/send/text` | `to`, `text`, `quotedMessageId?` |
| POST | `/send/image` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
| POST | `/send/video` | `to`, `file` or `url`, `caption?`, `viewOnce?`, `quotedMessageId?` |
| POST | `/send/audio` | `to`, `file` or `url`, `ptt?`, `quotedMessageId?`. With `ptt=true` (voice note) the file must be Ogg Opus; anything else is refused with a clear error (the gateway does not convert audio). |
| POST | `/send/document` | `to`, `file` or `url`, `filename?`, `mimetype?`, `caption?`, `quotedMessageId?` |
| POST | `/send/reaction` | `to`, `messageId`, `emoji` (empty string removes) |
| POST | `/send/location` | `to`, `latitude`, `longitude`, `name?`, `address?` |
| POST | `/send/contact` | `to`, `contactName`, `contactPhone` |
| POST | `/send/poll` | `to`, `question`, `options` (2 to 12), `multiSelect?` |
| POST | `/send/typing` | `to`, `duration?` (ms, max 10000). Explicit presence update. |
| POST | `/send/read` | `chatId`, `messageId`, `participant?`. Explicit read receipt. |

Media can be sent as a multipart upload (`file` field) or as JSON with a `url` field.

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

A status post is only delivered to the people it is addressed to. The gateway addresses it to the connection's known contacts and chats (recent chats first, at most 1000). If the connection does not know any contact yet, posting answers `409` instead of posting to nobody; wait a minute after connecting. Views, reactions and likes need WhatsApp's account-wide Read Receipts setting to be on. With it off the call succeeds but the response carries a `warning`, because WhatsApp then never shows the view to the owner.

Posts, views and interactions (likes, reactions and replies together) each have their own daily limit.

### Automatic status viewing and liking

Off for every connection until you switch it on (dashboard: Connections, open a connection, Auto status tab). It views the statuses of your contacts some time after they post, and sometimes likes them, so it looks like a person casually watching.

Settings, per connection, stored in the database:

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
- One status at a time, one view call each, with a random 30 to 180 second gap between any two views. The same person's statuses go in posted order; the order across people is shuffled.
- A deleted status is never viewed. Its pending view and like are cancelled when the deletion arrives, and it is checked again right before the view is sent. Statuses older than 23 hours, your own statuses, ignored numbers and non-post messages are skipped.
- Outside the active hours nothing is viewed or liked; items move to a random time shortly after the next window opens.
- After downtime, a pause, a reconnect or a restart, overdue items get new random times in a spread, never a burst.
- Status viewing starts as soon as the number is connected and the feature is switched on. There is no waiting period.
- Every view and like goes through the safety engine at the lowest priority, behind replies and manual actions. If the engine slows down or pauses the connection, the feature waits.
- Read receipts are never changed. While they are off on the account, views and likes would not be visible to the other person (turning them on also turns on blue ticks in chats), so the feature stays inactive and the summary and dashboard say why.
- A like only follows a successful automatic view, is rolled once per viewed status, is sent 20 to 120 seconds after the view, only while still within the active hours, and at most one per person per 24 hours.
- Failed views are retried 3 times with growing delays (about 1, 5 and 20 minutes), then marked failed, without holding up the others.
- The schedule is stored in the table `gw_auto_status` for 25 hours at most (counted from when the status was posted; a purge runs every 10 minutes), survives restarts and redeploys, and only the instance that holds the connection's lease runs it.

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/autostatus/settings` | Current settings and the hard ceilings |
| PUT | `/autostatus/settings` | Any of the settings above; unknown keys and out-of-range values are refused with `400` |
| GET | `/autostatus/summary` | `active`, `reason` (`off`, `read_receipts_off`, `paused`, `not_connected`, `outside_hours`), `today` (views, likes, skipped, failed), `pending`, `nextActionAt`, `readReceipts` |
| GET | `/autostatus/recent` | Recent automatic actions, newest first (`?limit=50`, at most 200) |

These routes use the same authentication as the others (the connection key, or the dashboard login under `/sessions/:name/autostatus/...`). Automatic actions also appear in `/activity`.

### Connection

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/health` | Public. Always 200 once up; includes the database state. |
| GET | `/session` | Info for the connection the key belongs to |
| POST | `/session/logout` | Unlinks the connection from WhatsApp. Link it again from the dashboard. |
| POST | `/session/reconnect` | Reconnects a connection that stopped on purpose (for example replaced by another session) |

### Global settings (dashboard login only)

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/settings` | Current values, allowed ranges, the fixed media retention (7 minutes) and the notices the dashboard shows |
| GET | `/settings/safety-limits` | The built-in safety limits (the same content as `/safety/limits`, without needing a connection). Used by the Safety guide. |
| PUT | `/settings` | Body `{ maxConnections?, maxMediaMb?, webhookRetries? }`. Values outside the ranges are refused. |

### Managing connections (dashboard login only)

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/sessions` | List connections |
| POST | `/sessions` | Create. Body `{ name, webhookUrl?, settings? }`. Returns the API key and signing secret once. |
| PUT | `/sessions/:name` | Body `{ webhookUrl?, settings?: { events?, downloadMedia?, maxMediaMb?, limitScale? } }` |
| POST | `/sessions/:name/rotate-key` | New API key, shown once |
| POST | `/sessions/:name/rotate-secret` | New webhook signing secret, shown once |
| POST | `/sessions/:name/webhook-test` | Sends one signed test event to the saved webhook URL now. Returns `{ ok, status?, ms, error? }`. |
| DELETE | `/sessions/:name` | Remove the connection |
| POST | `/sessions/:name/pair/code` | Body `{ phone }`. Returns a pairing code. |

---

## Webhooks

Every event is sent to the connection's own webhook URL:

```json
{
  "event": "message.received",
  "connectionId": "0b9c5a52-6f0e-4d52-9c33-0e6a3d7a1f10",
  "connectionName": "main",
  "timestamp": 1718000000000,
  "data": { }
}
```

### Delivery

Delivery never blocks message handling. Each connection has its own small queue (at most 500 waiting events; the oldest are dropped beyond that). Several deliveries run at once, so events can arrive slightly out of order; use `timestamp` and `X-ADVIX-Delivery` if order or duplicates matter. A failed delivery is retried up to 3 times with exponential backoff and random jitter, without holding up other events. After repeated failures a circuit breaker stops contacting a dead receiver for a while (30 seconds, doubling up to 10 minutes) and then probes it with a single request. Redirects are not followed, so use the final URL.

Webhook URLs must be `https://` when `BASE_URL` is https, and must not point to a private, loopback, link-local or cloud-metadata address. This is checked when the URL is saved and again on every delivery. `media.url` is a signed link that stops working after 7 minutes. The file itself is deleted after 7 minutes, and an expired or deleted link answers `410` with the error `File expired and deleted. Media is kept for 7 minutes after it is received.`.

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
| `group.participants.update` | Member added, removed, promoted or demoted |
| `group.updated` | Group name, description or settings changed |
| `call.received` | Incoming voice or video call |
| `contact.updated` | Contact name or pushname changed (off by default) |
| `presence.update` | Online, typing or offline presence (off by default) |
| `send.completed`, `send.failed` | A queued send finished or failed (always delivered) |
| `connection.paused`, `connection.resumed` | Protected pause started or ended (always delivered) |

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

When WhatsApp identifies a person by a `lid` instead of a phone number, `senderPhone` and `chatPhone` carry the real phone number where it can be determined, and `senderLid` carries the lid. `type` is the real content type (`text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contact`, `poll`, `reaction`, `protocol` and so on); encryption housekeeping keys are never reported as the type.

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

## n8n examples

Auto-reply when someone texts "invoice":

```text
Webhook Trigger (ADVIX-MD posts here)
  IF  data.text  contains  "invoice"
    HTTP Request
      POST  https://your-service.onrender.com/send/text
      Header:  X-API-Key: <that connection's key>
      Body:    { "to": "{{ $json.data.chatId }}", "text": "Hi! Your invoice is ready." }
```

Send a PDF: `POST /send/document` with `{ "to": "254712345678", "url": "https://yoursite.com/invoice-001.pdf", "filename": "Invoice-001.pdf", "mimetype": "application/pdf" }`.

Voice note: `POST /send/audio` as multipart with `file`, `to` and `ptt=true`. The file must be Ogg Opus (`.ogg`). WhatsApp accepts any other format and returns a message id, but the phone never shows it, so the gateway refuses it (it does not convert audio). Convert before sending, for example: `ffmpeg -i in.mp3 -c:a libopus -b:a 32k -ar 48000 -ac 1 out.ogg`.

Track delivery: trigger on `message.status` and switch on `data.status` (`delivered`, `read`, `played`).

Handle a queued send: if the response has `queued: true`, wait for the `send.completed` or `send.failed` webhook event carrying the same `queueId`.

---

## Phone number format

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

## Design principles

Simple (many numbers, one gateway, no bloat). Disk-free (nothing important lives on disk). Link-durable (encrypted Postgres storage so links survive redeploys). Careful (limits that protect the number without making automation impractical). Free-tier friendly (Render, Aiven, Supabase).

Open a GitHub issue or discussion for questions and ideas.


## Data retention

- WhatsApp events (messages, statuses, activity, the auto status schedule and its action ledger) are never kept longer than 25 hours, in memory or in the database.
- Downloaded media is deleted 7 minutes after it is received.
- Only connections, settings and the known-sender list are persistent.
