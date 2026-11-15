'use strict';

// Blog posts and the blog pages. Body is trusted HTML written here, never user input.

const { page, esc, origin, NAME } = require('./layout');

const POSTS = [
  {
    slug: 'connect-whatsapp-to-n8n',
    title: 'Connect WhatsApp to n8n with a webhook and one HTTP node',
    description: 'A step by step guide to receiving WhatsApp messages in n8n with a Webhook node and sending replies with an HTTP Request node.',
    date: '2026-11-14',
    read: 5,
    body: `
<p>You do not need a custom n8n node to use WhatsApp in a workflow. Two built-in nodes are enough: a <strong>Webhook</strong> node to receive events and an <strong>HTTP Request</strong> node to send.</p>
<h2>1. Receive messages</h2>
<ol><li>In n8n, add a <strong>Webhook</strong> node. Set the method to <code>POST</code> and copy its production URL.</li><li>In the gateway, open the connection, add a webhook and paste that URL.</li><li>Turn on the events you want, such as incoming messages. Leave the rest off to keep the traffic small.</li><li>Copy the signing secret. You will use it in the next guide to check that each request is genuine.</li></ol>
<p>Send yourself a message. The workflow now has the sender, the text and the message id as JSON.</p>
<h2>2. Send a reply</h2>
<p>Add an <strong>HTTP Request</strong> node after the webhook. Use method <code>POST</code>, the URL of your gateway plus <code>/send/text</code>, and your API key in the <code>x-api-key</code> header.</p>
<pre>POST /send/text
x-api-key: &lt;your key&gt;

{
  "to": "254712345678",
  "text": "Thanks, we got your message."
}</pre>
<p>Use an expression in <code>to</code> so the reply goes back to whoever wrote in.</p>
<h2>3. Respond quickly</h2>
<p>Webhooks wait for your workflow to answer. Set the Webhook node to respond immediately and do the slow work afterwards, so the gateway never waits on you.</p>
<div class="callout">Sending is queued and paced by the gateway, so a burst of requests from a workflow will not hit WhatsApp all at once.</div>
<h2>Next steps</h2>
<p>Add a signature check before you trust any request, and use <a href="/blog/send-whatsapp-buttons-and-lists">buttons and lists</a> to collect answers instead of free text.</p>`,
  },
  {
    slug: 'verify-webhook-signatures',
    title: 'How to verify webhook signatures in n8n and Node.js',
    description: 'Every webhook is signed with HMAC-SHA256. Here is how to check the signature and reject forged or replayed requests.',
    date: '2026-11-14',
    read: 4,
    body: `
<p>A webhook URL is just a web address. Anyone who learns it can post to it. A signature lets your workflow prove a request really came from your gateway and was not changed on the way.</p>
<h2>What is signed</h2>
<p>Each delivery has two headers: <code>X-ADVIX-Timestamp</code> and <code>X-ADVIX-Signature</code>. The signature is <code>sha256=</code> followed by the hex HMAC-SHA256 of the string <code>&lt;timestamp&gt;.&lt;raw body&gt;</code>, using your webhook secret as the key.</p>
<h2>Check it in Node.js</h2>
<pre>const crypto = require('crypto');

function isGenuine(rawBody, headers, secret) {
  const ts  = headers['x-advix-timestamp'];
  const sig = headers['x-advix-signature'] || '';
  const expected = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(ts + '.' + rawBody)
    .digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length &amp;&amp; crypto.timingSafeEqual(a, b);
}</pre>
<p>Use the <strong>raw</strong> body exactly as received. Parsing it to JSON and writing it back out can change the bytes and break the match.</p>
<h2>In n8n</h2>
<p>Turn on <em>Raw Body</em> in the Webhook node options, then add a Code node with the function above. If it returns false, stop the workflow.</p>
<h2>Reject replays</h2>
<p>Compare the timestamp to the current time and refuse anything older than a few minutes. A signed request that someone recorded then cannot be sent again later.</p>
<div class="callout">Compare signatures with a constant-time function such as <code>timingSafeEqual</code>, never with <code>===</code>.</div>`,
  },
  {
    slug: 'reduce-whatsapp-ban-risk',
    title: 'Automating WhatsApp without getting banned: what actually helps',
    description: 'Practical habits that lower the risk of a WhatsApp number being restricted when you automate it: pacing, daily limits, warm-up and human takeover.',
    date: '2026-11-14',
    read: 6,
    body: `
<p>Nobody can promise a number will never be restricted. What you can do is make your account behave like a person who uses WhatsApp every day, and avoid the patterns that get accounts flagged.</p>
<h2>Start slowly</h2>
<p>A number that links today and sends hundreds of messages tomorrow looks nothing like a person. Warm it up: a low daily total at first, growing over a few weeks. ${esc(NAME())} does this for you, with limits that rise as the connection ages.</p>
<h2>Pace every message</h2>
<p>People type, then send, then pause. Bursts of identical messages at machine speed stand out. Spread sends over time and leave room between them.</p>
<h2>Be careful with first contact</h2>
<p>Messaging people who have never spoken to you is the fastest way to be reported. Keep first-contact volume small, and only message people who asked to hear from you.</p>
<h2>Let a human take over</h2>
<p>If you answer a customer from your phone while a bot is also replying, you get confusing and robotic conversations. Pause automation for that chat when a person steps in. The gateway does this by default.</p>
<h2>Do not repeat yourself</h2>
<p>Sending the same text to many people looks like spam. Vary your messages and avoid sending the same message to the same person twice.</p>
<h2>Use a number you can afford to lose</h2>
<p>Treat the risk as real. Keep important personal chats off the number you automate, and have a plan if it is ever restricted.</p>
<div class="callout">These habits lower the risk. They do not remove it. Automating a normal WhatsApp account can break WhatsApp's terms.</div>`,
  },
  {
    slug: 'send-whatsapp-buttons-and-lists',
    title: 'Send WhatsApp buttons and lists, and handle the replies',
    description: 'How to send buttons, lists and link buttons through the API, fall back to a plain text menu, and read the tap in your webhook.',
    date: '2026-11-14',
    read: 5,
    body: `
<p>Choices are easier to answer than free text, and easier for a workflow to read. The gateway has three endpoints for them: <code>/send/buttons</code>, <code>/send/list</code> and <code>/send/template</code>.</p>
<h2>Buttons</h2>
<pre>POST /send/buttons

{
  "to": "254712345678",
  "text": "Shall we confirm your booking?",
  "footer": "Reply any time",
  "buttons": [
    { "id": "yes", "text": "Yes" },
    { "id": "no",  "text": "No" }
  ]
}</pre>
<p>You can send up to three buttons. Each has an <code>id</code> you choose, which is what comes back when it is tapped.</p>
<h2>Lists</h2>
<p><code>/send/list</code> takes a <code>buttonText</code> and sections of rows, up to ten rows in all. Each row has an <code>id</code>, a <code>title</code> and an optional <code>description</code>.</p>
<h2>Link and call buttons</h2>
<p><code>/send/template</code> mixes quick replies with one link button and one call button.</p>
<h2>Native or plain text</h2>
<p>WhatsApp decides which accounts can show interactive messages, and changes it without notice. So every endpoint accepts <code>"mode": "text"</code>, which sends the same choices as a numbered text menu that every phone can show. Use it wherever the message must always work.</p>
<h2>Read the answer</h2>
<p>A tap arrives as an ordinary message event with a <code>reply</code> field:</p>
<pre>{
  "event": "message.received",
  "reply": { "kind": "button", "id": "yes", "title": "Yes" }
}</pre>
<p>Branch on <code>reply.id</code> in your workflow. Poll votes arrive the same way, in a <code>pollVote</code> field with the selected options.</p>`,
  },
];

const bySlug = (s) => POSTS.find((p) => p.slug === s);
const BLOG_DESC = (n) => `Guides for connecting WhatsApp to n8n and your own backend with ${n}: webhooks, signatures, buttons and lists, and keeping a number healthy.`;

function index(req) {
  const base = origin(req);
  const jsonld = [
    { '@context': 'https://schema.org', '@type': 'Blog', name: `${NAME()} blog`, url: base + '/blog', blogPost: POSTS.map((p) => ({ '@type': 'BlogPosting', headline: p.title, url: `${base}/blog/${p.slug}`, datePublished: p.date })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: 'Blog', item: base + '/blog' }] },
  ];
  const body = `
<div class="wrap page-head"><p class="crumbs"><a href="/">Home</a> / Blog</p><h1>Guides for building on WhatsApp.</h1><p class="lede">Short, practical write-ups on webhooks, signatures, buttons and keeping a number healthy.</p></div>
<div class="wrap posts">${POSTS.map((p, i) => `<a class="post-card" href="/blog/${p.slug}" data-reveal style="--i:${i % 2}"><span class="tag num" style="align-self:flex-start;background:var(--primary-soft);color:var(--primary)">${p.read} min read</span><h2>${esc(p.title)}</h2><p>${esc(p.description)}</p><span class="more">Read the guide &rarr;</span></a>`).join('')}</div>`;
  return page({ title: 'Blog', description: BLOG_DESC(NAME()), path: '/blog', req, jsonld }, body);
}

function post(req, slug) {
  const p = bySlug(slug);
  if (!p) return null;
  const base = origin(req);
  const i = POSTS.indexOf(p);
  const nxt = POSTS[(i + 1) % POSTS.length];
  const jsonld = [
    { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.description, datePublished: p.date, dateModified: p.date, mainEntityOfPage: `${base}/blog/${p.slug}`, image: `${base}/og.svg`, author: { '@type': 'Organization', name: NAME() }, publisher: { '@type': 'Organization', name: NAME(), logo: { '@type': 'ImageObject', url: `${base}/logo.svg` } } },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: 'Blog', item: base + '/blog' }, { '@type': 'ListItem', position: 3, name: p.title, item: `${base}/blog/${p.slug}` }] },
  ];
  const body = `
<div class="wrap page-head"><p class="crumbs"><a href="/">Home</a> / <a href="/blog">Blog</a></p><h1>${esc(p.title)}</h1><p class="meta num"><time datetime="${p.date}">${p.date}</time><span>${p.read} min read</span></p></div>
<article class="wrap prose">${p.body}<div class="next"><p style="color:var(--muted);font-size:14px">Next guide</p><a href="/blog/${nxt.slug}">${esc(nxt.title)} &rarr;</a></div></article>`;
  return page({ title: p.title, description: p.description, path: `/blog/${p.slug}`, nav: '/blog', req, type: 'article', jsonld, published: p.date, modified: p.date }, body);
}

module.exports = { POSTS, index, post };
