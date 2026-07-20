'use strict';
/* ADVIX-MD landing page v3 — behavior script. */

// ── Splash: locks scroll, uses svh for real mobile viewport, always plays ──
(function(){
  const splash = document.getElementById('splash');
  document.body.classList.add('g-locked');
  setTimeout(()=>{
    splash.classList.add('gone');
    document.body.classList.remove('g-locked');
  }, 2600);
})();

// ── Hamburger panel ──
const menuBtn = document.getElementById('menuBtn');
const closeBtn = document.getElementById('closeBtn');
const panel = document.getElementById('panel');
const scrim = document.getElementById('scrim');
function openPanel(){ panel.classList.add('show'); scrim.classList.add('show'); }
function closePanel(){ panel.classList.remove('show'); scrim.classList.remove('show'); }
menuBtn.addEventListener('click', openPanel);
closeBtn.addEventListener('click', closePanel);
scrim.addEventListener('click', closePanel);

// ── Staggered scroll reveal (per-card delay within each grid) ──
document.querySelectorAll('[data-reveal-group]').forEach(group => {
  Array.from(group.children).forEach((child, i) => {
    child.classList.add('g-reveal');
    child.style.transitionDelay = `${Math.min(i, 6) * 70}ms`;
  });
});
const io = new IntersectionObserver(entries=>{
  entries.forEach(e=>{ if(e.isIntersecting){ e.target.classList.add('in'); io.unobserve(e.target); } });
}, { threshold:.15 });
document.querySelectorAll('.g-reveal').forEach(el=> io.observe(el));

// ── Public health check ──
(async function(){
  const dot = document.getElementById('healthDot');
  const txt = document.getElementById('healthTxt');
  try{
    const r = await fetch('/health');
    const d = await r.json();
    if(d.status === 'connected'){ dot.className='g-dot on'; txt.textContent='Bot online — connected'; }
    else if(d.status === 'connecting'){ dot.className='g-dot busy'; txt.textContent='Bot online — connecting'; }
    else { dot.className='g-dot off'; txt.textContent='Bot online — WhatsApp disconnected'; }
  }catch{ document.getElementById('healthDot').className='g-dot off'; txt.textContent='Cannot reach server'; }
})();

// ── Sticky CTA — appears once the hero has scrolled past ──
const stickyCta = document.getElementById('stickyCta');
const heroEl = document.querySelector('.g-hero');
if (stickyCta && heroEl) {
  const heroObserver = new IntersectionObserver(([entry]) => {
    stickyCta.classList.toggle('show', !entry.isIntersecting);
  }, { threshold: 0 });
  heroObserver.observe(heroEl);
}

// ── Animated counters — count up once visible ──
document.querySelectorAll('[data-count]').forEach(el => {
  const target = parseFloat(el.getAttribute('data-count'));
  const suffix = el.getAttribute('data-suffix') || '';
  const decimals = el.getAttribute('data-decimals') ? parseInt(el.getAttribute('data-decimals'), 10) : 0;
  const counterObs = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    counterObs.disconnect();
    const duration = 1200;
    const start = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = (target * eased).toFixed(decimals) + suffix;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }, { threshold: .4 });
  counterObs.observe(el);
});

// ── FAQ accordion ──
document.querySelectorAll('.g-faq-item').forEach(item => {
  item.querySelector('.g-faq-q').addEventListener('click', () => {
    const wasOpen = item.classList.contains('open');
    document.querySelectorAll('.g-faq-item.open').forEach(o => o.classList.remove('open'));
    if (!wasOpen) item.classList.add('open');
  });
});

// ── Terminal demo — types out lines in a loop ──
(function(){
  const lines = document.querySelectorAll('.g-terminal-line');
  if (!lines.length) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) { lines.forEach(l => l.classList.add('show')); return; }
  let i = 0;
  function step() {
    lines.forEach(l => l.classList.remove('show'));
    for (let j = 0; j <= i; j++) lines[j].classList.add('show');
    i = (i + 1) % lines.length;
    setTimeout(step, i === 0 ? 1800 : 550);
  }
  step();
})();

// ── Animated first-person demo chat ──────────────────────────────────
// Sequence: your message appears → single grey tick → double grey tick →
// (500ms later) double BLUE tick (read) → other side types → their reply
// appears → you send a second message (same tick sequence) → loop.
(function(){
  const b1 = document.getElementById('demoB1');
  const b2 = document.getElementById('demoB2');
  const typing = document.getElementById('demoTyping');
  const reply = document.getElementById('demoReply');
  const webhookCard = document.getElementById('webhookFloat');
  if (!b1) return;

  const TICK_SENT = '<svg viewBox="0 0 16 15"><path class="grey" d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.88a.32.32 0 0 1-.484.032l-.358-.325a.32.32 0 0 0-.484.032l-.378.48a.418.418 0 0 0 .036.54l1.32 1.267a.32.32 0 0 0 .484-.034l6.272-8.048a.366.366 0 0 0-.064-.512z"/></svg>';
  const TICK_DELIVERED = '<svg viewBox="0 0 16 15"><path class="grey" d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.88a.32.32 0 0 1-.484.032l-.358-.325a.32.32 0 0 0-.484.032l-.378.48a.418.418 0 0 0 .036.54l1.32 1.267a.32.32 0 0 0 .484-.034l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.88a.32.32 0 0 1-.484.032L1.892 7.77a.366.366 0 0 0-.516.005l-.423.433a.364.364 0 0 0 .006.514l3.255 3.185a.32.32 0 0 0 .484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg>';
  const TICK_READ = '<svg viewBox="0 0 16 15"><path class="blue" d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.88a.32.32 0 0 1-.484.032l-.358-.325a.32.32 0 0 0-.484.032l-.378.48a.418.418 0 0 0 .036.54l1.32 1.267a.32.32 0 0 0 .484-.034l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.88a.32.32 0 0 1-.484.032L1.892 7.77a.366.366 0 0 0-.516.005l-.423.433a.364.364 0 0 0 .006.514l3.255 3.185a.32.32 0 0 0 .484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg>';

  const wait = ms => new Promise(r => setTimeout(r, ms));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function setTick(bubble, state) {
    const tickEl = bubble.querySelector('.g-tick');
    if (!tickEl) return;
    tickEl.innerHTML = state === 'read' ? TICK_READ : state === 'delivered' ? TICK_DELIVERED : TICK_SENT;
  }
  function resetAll() {
    [b1, b2, reply].forEach(el => el.classList.remove('show'));
    typing.classList.remove('show');
    setTick(b1, 'sent'); setTick(b2, 'sent');
  }

  async function playOnce() {
    resetAll();
    await wait(500);

    b1.classList.add('show'); setTick(b1, 'sent');
    await wait(500);
    setTick(b1, 'delivered');
    await wait(500);
    setTick(b1, 'read');
    if (webhookCard) webhookCard.classList.add('pulse-now');
    await wait(700);

    typing.classList.add('show');
    await wait(1700);
    typing.classList.remove('show');
    if (webhookCard) webhookCard.classList.remove('pulse-now');
    reply.classList.add('show');
    await wait(1600);

    b2.classList.add('show'); setTick(b2, 'sent');
    await wait(500);
    setTick(b2, 'delivered');
    await wait(500);
    setTick(b2, 'read');
    await wait(2200);
  }

  if (reduced) {
    // Show a single static "final" state instead of looping for reduced-motion users.
    b1.classList.add('show'); setTick(b1, 'read');
    reply.classList.add('show');
    b2.classList.add('show'); setTick(b2, 'read');
    return;
  }

  (async function loop(){ while (true) { await playOnce(); } })();
})();
