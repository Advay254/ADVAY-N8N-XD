'use strict';
/* ADVIX-MD landing page v3 — behavior script. No splash, no hamburger. */

// ── Staggered scroll reveal (per-card delay within each grid/list) ──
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
  if (!dot) return;
  try{
    const r = await fetch('/health');
    const d = await r.json();
    if(d.status === 'connected'){ dot.className='g-dot on'; txt.textContent='Bot online — connected'; }
    else if(d.status === 'connecting'){ dot.className='g-dot busy'; txt.textContent='Bot online — connecting'; }
    else { dot.className='g-dot off'; txt.textContent='Bot online — WhatsApp disconnected'; }
  }catch{ dot.className='g-dot off'; txt.textContent='Cannot reach server'; }
})();

// ── Bottom nav — highlights the section currently in view ──
(function(){
  const navItems = document.querySelectorAll('.g-bn-item[data-section]');
  if (!navItems.length) return;
  const sections = Array.from(navItems)
    .map(item => document.getElementById(item.getAttribute('data-section')))
    .filter(Boolean);
  if (!sections.length) return;
  const sectionObs = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      navItems.forEach(item => item.classList.toggle('active', item.getAttribute('data-section') === entry.target.id));
    });
  }, { rootMargin: '-40% 0px -50% 0px', threshold: 0 });
  sections.forEach(s => sectionObs.observe(s));
})();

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

// ── Copy-to-clipboard (deploy terminal command) ──
document.querySelectorAll('.g-copy-btn[data-copy]').forEach(btn => {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    btn.classList.add('copied');
    btn.innerHTML = '';
    const i = document.createElement('i');
    i.setAttribute('data-icon', 'check');
    btn.appendChild(i);
    advixHydrateIcons(btn);
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.innerHTML = '';
      const i2 = document.createElement('i');
      i2.setAttribute('data-icon', 'copy');
      btn.appendChild(i2);
      advixHydrateIcons(btn);
    }, 1600);
  });
});

// ── Animated first-person demo chat ──────────────────────────────────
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

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) {
    b1.classList.add('show'); setTick(b1, 'read');
    reply.classList.add('show');
    b2.classList.add('show'); setTick(b2, 'read');
    return;
  }

  (async function loop(){ while (true) { await playOnce(); } })();
})();
