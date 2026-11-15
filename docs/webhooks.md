# Multiple webhooks

A connection can notify up to three addresses: the main one plus two extra. Each has its own address and its own choice of events.

- Each address is delivered, retried and signed on its own, so one slow address never holds up another.
- All of them are signed with the connection's signing secret (see the signature section of the API reference in the dashboard).
- Set them on the connection's Webhook and keys tab. The Test button sends a `webhook.test` event to one address.
- In the delivery log, an attempt to an extra webhook carries `webhook` and the id of that webhook.

## API

`PUT /sessions/:name` accepts `webhooks: [{ id?, url, events }]`, at most 2 extras. `POST /sessions/:name/webhook-test` accepts `{ webhook: id }` to test one extra address. The connection list returns `limits.maxWebhooks` (3), and each connection includes its `webhooks`.

Addresses are checked before use, so an address that points at a private network is refused.
