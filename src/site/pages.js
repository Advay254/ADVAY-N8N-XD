'use strict';

// Home and About. Plain template literals, no framework. Copy here is written to be true of the product:
// nothing promises that a number cannot be banned, because no gateway can.

const { page, esc, icon, origin, NAME } = require('./layout');

const FAQ = [
  ['Is this the official WhatsApp API?', 'No. It links a normal WhatsApp account to your server the same way WhatsApp Web does. It is not the WhatsApp Business Platform and it is not affiliated with WhatsApp or Meta.'],
  ['Can my number get banned?', 'It can. Any tool that automates a normal WhatsApp account carries that risk. The built-in pacing, daily caps, warm-up and human takeover are there to keep your behaviour close to a real person, and they lower the risk. They cannot remove it. Use a number you can afford to lose and never message people who did not ask to hear from you.'],
  ['Does it work with n8n?', 'Yes. Receive events with a Webhook node, send with an HTTP Request node. Webhooks are signed with HMAC-SHA256 so a workflow can check a message really came from your gateway.'],
  ['What do I need to run it?', 'A Node.js host and a Postgres database. Object storage (S3 compatible) is optional and is only used for keeping media.'],
  ['Can I send buttons and lists?', 'Yes. Buttons, lists and link buttons can be sent natively. WhatsApp decides which accounts can show them and changes that without notice, so every one of them also has a plain text mode that works on every phone. A tap arrives as a normal event with the id you chose.'],
  ['Can more than one WhatsApp number be connected?', 'Yes. Each connection has its own settings, safety limits and up to three webhooks, each with its own choice of events.'],
  ['Where does my data live?', 'On your own server and your own database. Message history is kept for as long as your retention settings say and then removed.'],
];

const REQ = `POST /send/buttons
x-api-key: <your key>

{
  "to": "254712345678",
  "text": "Your table is booked for 7pm.",
  "buttons": [
    { "id": "confirm", "text": "Confirm" },
    { "id": "move",    "text": "Change time" }
  ]
}`;

const REQ_HTML = `<span class="tk-k">POST</span> <span class="tk-g">/send/buttons</span>
<span class="tk-k">x-api-key:</span> &lt;your key&gt;

{
  <span class="tk-k">"to"</span>: <span class="tk-s">"254712345678"</span>,
  <span class="tk-k">"text"</span>: <span class="tk-s">"Your table is booked for 7pm."</span>,
  <span class="tk-k">"buttons"</span>: [
    { <span class="tk-k">"id"</span>: <span class="tk-s">"confirm"</span>, <span class="tk-k">"text"</span>: <span class="tk-s">"Confirm"</span> },
    { <span class="tk-k">"id"</span>: <span class="tk-s">"move"</span>,    <span class="tk-k">"text"</span>: <span class="tk-s">"Change time"</span> }
  ]
}`;

const HOOK = `{
  "event": "message.received",
  "reply": {
    "kind": "button",
    "id": "confirm",
    "title": "Confirm"
  }
}`;

function home(req) {
  const base = origin(req);
  const description = `${NAME()} links a WhatsApp account to n8n or any backend. Send with one HTTP call, receive signed webhooks, and keep sending within safety limits that lower the risk of a ban.`;
  const jsonld = [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: NAME(), url: base + '/', description },
    { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: NAME(), applicationCategory: 'DeveloperApplication', operatingSystem: 'Any (Node.js)', description, url: base + '/', image: base + '/og.svg', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ];

  const body = `
<section class="hero"><div class="wrap hero-grid">
  <div>
    <h1 data-in style="--i:0">WhatsApp for n8n, <em>without the glue code.</em></h1>
    <p class="lede" data-in style="--i:1">Link a number, point a webhook at your workflow, and send with one HTTP call. Signed webhooks, a delivery queue and safety limits come built in.</p>
    <div class="cta-row" data-in style="--i:2"><a class="btn btn-primary" href="#how">See how it works</a><a class="btn btn-quiet" href="/blog">Read the guides</a></div>
    <p class="hero-note" data-in style="--i:3">Self-hosted. Node.js and Postgres. Independent of WhatsApp and Meta.</p>
  </div>
  <div class="stage" data-in style="--i:3" aria-label="An example request and the message it sends">
    <div class="panel"><div class="panel-bar"><span class="method">POST</span><span>Send buttons</span></div><pre>${REQ_HTML}</pre></div>
    <div class="phone" aria-hidden="true">
      <div class="phone-top"><span class="avatar-dot">A</span>Amina</div>
      <div class="msgs">
        <div class="bub bub-in">Hi, can I book a table tonight?</div>
        <div class="bub bub-out">Your table is booked for 7pm.</div>
        <div class="choices"><div class="choice is-picked">Confirm</div><div class="choice">Change time</div></div>
        <div class="bub-meta num">Delivered 18:02</div>
      </div>
    </div>
  </div>
</div></section>

<section id="features"><div class="wrap">
  <div class="sec-head" data-reveal><p class="eyebrow">What you get</p><h2>Everything between your workflow and WhatsApp.</h2><p>The parts you would otherwise build yourself, already working together.</p></div>
  <div class="feat">
    <div class="tile wide" data-reveal style="--i:0">${icon('send')}<h3>Send anything with one call</h3><p>Text, images, video, voice notes, documents, polls, buttons and lists. Each is a plain JSON request, queued and retried for you.</p><div class="tags"><span class="tag">Text</span><span class="tag">Media</span><span class="tag">Polls</span><span class="tag">Buttons</span><span class="tag">Lists</span><span class="tag">Link buttons</span></div></div>
    <div class="tile" data-reveal style="--i:1">${icon('bell')}<h3>Signed webhooks</h3><p>Up to three per connection, each with its own events. Every delivery carries an HMAC-SHA256 signature you can verify.</p></div>
    <div class="tile" data-reveal style="--i:0">${icon('shield')}<h3>Safety engine</h3><p>Pacing, daily caps and warm-up for new numbers. Replies from a person pause your automation.</p></div>
    <div class="tile" data-reveal style="--i:1">${icon('layers')}<h3>Many numbers</h3><p>Run several connections side by side, each with its own limits, keys and webhooks.</p></div>
    <div class="tile" data-reveal style="--i:2">${icon('list')}<h3>A log you can read</h3><p>Every send and every webhook delivery is recorded, so you can see what happened and replay what failed.</p></div>
    <div class="tile wide" data-reveal style="--i:0">${icon('server')}<h3>Yours to run</h3><p>One Node.js service and a Postgres database. Your messages stay on your own server, not in someone else's cloud.</p></div>
  </div>
</div></section>

<section id="how" style="padding-top:0"><div class="wrap">
  <div class="sec-head" data-reveal><p class="eyebrow">How it works</p><h2>Connected in minutes, not a week.</h2></div>
  <div class="steps">
    <div class="step" data-reveal style="--i:0"><h3>Link your number</h3><p>Scan a code or enter a pairing code on the phone. The session is kept, so you only do it once.</p></div>
    <div class="step" data-reveal style="--i:1"><h3>Add a webhook</h3><p>Paste your n8n Webhook URL. Choose the events you want, and copy the signing secret.</p></div>
    <div class="step" data-reveal style="--i:2"><h3>Send and receive</h3><p>Call the send endpoints with your key. Replies, taps and poll votes come back as events.</p></div>
  </div>
</div></section>

<section style="padding-top:0"><div class="wrap">
  <div class="sec-head" data-reveal><p class="eyebrow">The whole loop</p><h2>Ask a question. Get the answer as data.</h2><p>Send a message with choices. When the person taps one, your workflow receives the id you picked, ready to branch on.</p></div>
  <div class="code-grid">
    <div class="panel" data-reveal><div class="panel-bar"><span class="method">POST</span><span>/send/buttons</span><button class="copy" type="button" data-copy="c1">Copy</button></div><pre id="c1">${esc(REQ)}</pre></div>
    <div class="panel" data-reveal style="--i:1"><div class="panel-bar"><span class="method">WEBHOOK</span><span>Your workflow receives</span><button class="copy" type="button" data-copy="c2">Copy</button></div><pre id="c2">${esc(HOOK)}</pre></div>
  </div>
</div></section>

<section style="padding-top:0"><div class="wrap"><div class="band" data-reveal>
  <p class="eyebrow">Built with caution</p>
  <h2>Careful by default, honest about the risk.</h2>
  <p>Automating a personal WhatsApp account is never risk free. The gateway keeps your sending patterns steady and human-looking, and it tells you plainly when you are pushing too hard.</p>
  <div class="stats">
    <div class="stat"><b>Paced sending</b><span>Messages leave at a natural rhythm, with typing time included.</span></div>
    <div class="stat"><b>Daily limits</b><span>Caps per connection, with a gentler ramp for new numbers.</span></div>
    <div class="stat"><b>Human takeover</b><span>When you reply from your phone, automation steps back.</span></div>
    <div class="stat"><b>Duplicate guard</b><span>The same message to the same person is held back.</span></div>
  </div>
</div></div></section>

<section id="faq"><div class="wrap">
  <div class="sec-head" data-reveal><p class="eyebrow">Questions</p><h2>Straight answers.</h2></div>
  <div class="faq" data-reveal>${FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div>
</div></section>`;

  return page({ title: `${NAME()}: WhatsApp for n8n and any backend`, description, path: '/', req, jsonld }, body);
}

function about(req) {
  const base = origin(req);
  const description = `What ${NAME()} is, who it is for, how it is built and what it will not do. An independent, self-hosted WhatsApp gateway for n8n and any backend.`;
  const jsonld = [
    { '@context': 'https://schema.org', '@type': 'AboutPage', name: `About ${NAME()}`, url: base + '/about', description },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: 'About', item: base + '/about' }] },
  ];
  const body = `
<div class="wrap page-head"><p class="crumbs"><a href="/">Home</a> / About</p><h1>A WhatsApp gateway that respects your time.</h1><p class="lede">${esc(NAME())} exists so a workflow can talk to WhatsApp without a pile of custom code to keep alive.</p></div>
<div class="wrap prose">
  <h2>What it is</h2>
  <p>${esc(NAME())} is a small service that connects a WhatsApp account to your own systems. You send messages by calling an HTTP endpoint. You receive messages, replies, button taps and poll votes as signed webhooks. It was built for n8n first, and works with anything that can make and receive HTTP requests.</p>
  <h2>Who it is for</h2>
  <ul><li>People building WhatsApp automations in n8n, Make or their own code.</li><li>Small businesses that want order updates, bookings and reminders on the channel their customers already use.</li><li>Developers who want to own the infrastructure instead of renting it.</li></ul>
  <h2>How it is built</h2>
  <p>It is a Node.js service on top of the open source Baileys library, with Postgres for state and optional S3 compatible storage for media. Every outgoing webhook is signed. Every request goes through a safety layer that paces sending and enforces limits.</p>
  <div class="callout">It is an independent project. It is not the WhatsApp Business Platform and it is not affiliated with WhatsApp or Meta.</div>
  <h2>What it will not do</h2>
  <ul><li>Promise that a number cannot be restricted. No tool can.</li><li>Help with spam, scraping or messaging people who have not agreed to hear from you.</li><li>Deliver view-once media to a linked device. WhatsApp does not send it there.</li></ul>
  <h2>Keep reading</h2>
  <p>The <a href="/blog">blog</a> has practical guides: connecting n8n, verifying signatures, sending choices and keeping a number healthy.</p>
</div>`;
  return page({ title: `About ${NAME()}`, description, path: '/about', req, jsonld }, body);
}

module.exports = { home, about };
