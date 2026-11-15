# Interactive messages and answers

Three send endpoints let a person answer by tapping instead of typing. They follow exactly the same rules as every other send route: the safety engine paces and limits them, human takeover applies, they are queued when needed, and they appear in history.

All three take `to`, `text`, an optional `footer`, an optional `quotedMessageId`, an optional `ignorePause`, and an optional `mode`.

## mode

- `native` (default) sends a real WhatsApp button, list or template message.
- `text` sends the same choices as a numbered text menu (`1. Yes`, `2. No`). It shows on every phone. The person answers by typing the number or the words, which arrives as a normal text message.

WhatsApp decides which accounts can show native interactive messages and changes this without notice. A native message can be accepted by the server and still show as plain text, or not at all, on the other phone. Use `mode: "text"` wherever it must always work.

## POST /send/buttons

```json
{
  "to": "254700000000",
  "text": "Shall we confirm your booking?",
  "footer": "Reply any time",
  "buttons": [
    { "id": "yes", "text": "Yes" },
    { "id": "no", "text": "No" }
  ]
}
```

1 to 3 buttons. Each `id` must be different. Button text is cut to 25 characters.

## POST /send/list

```json
{
  "to": "254700000000",
  "text": "What would you like?",
  "buttonText": "Menu",
  "sections": [
    { "title": "Drinks", "rows": [
      { "id": "tea", "title": "Tea", "description": "Hot or iced" },
      { "id": "coffee", "title": "Coffee" }
    ] }
  ]
}
```

Up to 10 rows in all. Row titles are cut to 24 characters, descriptions to 72, and `buttonText` to 20.

## POST /send/template

Quick replies together with one link button and one call button.

```json
{
  "to": "254700000000",
  "text": "Your order is ready.",
  "buttons": [
    { "type": "quickreply", "id": "thanks", "text": "Thanks" },
    { "type": "url", "text": "Track order", "url": "https://example.com/track" },
    { "type": "call", "text": "Call us", "phone": "254711111111" }
  ]
}
```

Up to 5 buttons: at most 3 quick replies, 1 link and 1 call.

## Answers

An answer arrives as an ordinary `message.received` event with one extra field in `data`. Nothing that was already in the event changed.

```json
{ "reply": { "kind": "button", "id": "yes", "title": "Yes" } }
```

`kind` is `button`, `list` or `interactive`. A list answer also has `description`. A template quick reply can carry `index`, and a native flow answer carries `name` and `data`. The `id` is the one you set when you sent the message.

### Poll votes

```json
{ "pollVote": { "pollMessageId": "ID", "question": "Lunch?", "selectedOptions": ["Yes"], "retracted": false, "decoded": true } }
```

A vote is encrypted for the poll's creator and can be read only while the gateway still has the poll message. Otherwise the event still arrives with `decoded: false`, an empty `selectedOptions` and the `pollMessageId`, so you can match it to your own records. A person who removes their vote gives `retracted: true`.
