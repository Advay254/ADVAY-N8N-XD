// How the interface feels: haptics, staggered arrivals, exit animations, the sliding nav pill.
// Plain DOM, no dependencies, safe to load on every page. Nothing here changes what a screen does;
// if this file fails to run, every screen still works.

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const HAPTIC_KEY = 'advix-haptics';

function hapticsOn() {
  try { return localStorage.getItem(HAPTIC_KEY) !== 'off'; } catch { return true; }
}

// Android and most phones: the Vibration API. iPhone Safari has none, but toggling a native switch
// checkbox gives a light tap on iOS 17.4 and newer. It only works inside a real touch, so it is best effort.
let iosLabel = null;
function iosTap() {
  try {
    if (!iosLabel) {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('switch', '');
      box.id = 'advix-haptic';
      box.tabIndex = -1;
      const label = document.createElement('label');
      label.htmlFor = box.id;
      label.setAttribute('aria-hidden', 'true');
      label.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
      label.append(box);
      document.body.append(label);
      iosLabel = label;
    }
    iosLabel.click();
  } catch { /* no haptics here */ }
}

const PATTERNS = { light: 8, medium: 14, success: [10, 40, 16], error: [24, 50, 24] };
export function haptic(kind = 'light') {
  if (!hapticsOn()) return;
  if (typeof navigator.vibrate === 'function') { navigator.vibrate(PATTERNS[kind] || 8); return; }
  iosTap();
  if (kind === 'success' || kind === 'error') setTimeout(iosTap, 90);
}

// ---- Haptics on touch, on the controls people press ----
const PRESSABLE = '.btn, .nav-item, .tab, .chip-btn, .menu-item, .row-link, .swatch, .endpoint > summary';
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') return;
  const t = e.target instanceof Element ? e.target.closest(PRESSABLE) : null;
  if (t && !t.disabled && t.getAttribute('aria-disabled') !== 'true') haptic('light');
}, { passive: true });
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t instanceof Element && t.matches('.switch input, .check input')) haptic('medium');
}, true);

// ---- Exit animations: modals and toasts play their exit before they leave the page ----
const realRemove = Element.prototype.remove;
Element.prototype.remove = function remove() {
  const el = this;
  if (reduce.matches || !el.classList || el.dataset.leaving || !(el.classList.contains('modal-layer') || el.classList.contains('toast'))) {
    return realRemove.call(el);
  }
  el.dataset.leaving = '1';
  el.classList.add('is-leaving');
  const done = () => realRemove.call(el);
  setTimeout(done, el.classList.contains('modal-layer') ? 270 : 170);
};

// ---- Route arrivals and staggered rows ----
let routeAt = 0;
const STAGGER = '.rows, .grid-cards, .grid-stats, .switch-list, .grid-2, .stack-lg';

function stagger(root) {
  const hosts = root.matches && root.matches(STAGGER) ? [root] : [];
  if (root.querySelectorAll) hosts.push(...root.querySelectorAll(STAGGER));
  for (const host of hosts) {
    if (host.hasAttribute('data-stagger') || host.closest('.modal')) continue;
    host.setAttribute('data-stagger', '');
    let i = 0;
    for (const child of host.children) child.style.setProperty('--i', String(i++));
  }
}

function swapIcons(m) {
  if (!(m.target instanceof Element) || !m.removedNodes.length) return;
  if (!m.target.matches('.btn, .affix, .btn-icon, button')) return;
  for (const n of m.addedNodes) if (n instanceof Element && n.classList.contains('icon')) {
    n.classList.add('icon-swap');
    setTimeout(() => n.classList.remove('icon-swap'), 260);
  }
}

// ---- The nav pill: one shape that travels to the selected item ----
function bindNav(nav) {
  if (nav.dataset.pill) return;
  nav.dataset.pill = '1';
  const pill = document.createElement('span');
  pill.className = 'nav-pill';
  pill.setAttribute('aria-hidden', 'true');
  nav.prepend(pill);

  let first = true;
  const place = () => {
    const cur = nav.querySelector('[aria-current="page"]');
    if (!cur) { nav.classList.remove('has-pill'); return; }
    const x = cur.offsetLeft, y = cur.offsetTop;
    if (first) { pill.style.transition = 'none'; }
    pill.style.width = cur.offsetWidth + 'px';
    pill.style.height = cur.offsetHeight + 'px';
    pill.style.transform = `translate(${x}px, ${y}px)`;
    nav.classList.add('has-pill');
    if (first) { void pill.offsetWidth; pill.style.transition = ''; first = false; }
    if (nav.scrollWidth > nav.clientWidth && cur.scrollIntoView) cur.scrollIntoView({ inline: 'center', block: 'nearest', behavior: reduce.matches ? 'auto' : 'smooth' });
  };
  new MutationObserver(place).observe(nav, { attributes: true, attributeFilter: ['aria-current'], subtree: true, childList: true });
  window.addEventListener('resize', place, { passive: true });
  requestAnimationFrame(place);
}

// ---- The top bar gains a hairline once the page scrolls ----
function bindTopbar(bar) {
  if (bar.dataset.scroll) return;
  bar.dataset.scroll = '1';
  const on = () => bar.classList.toggle('is-scrolled', window.scrollY > 4);
  window.addEventListener('scroll', on, { passive: true });
  on();
}

function scan(node) {
  if (!(node instanceof Element)) return;
  const navs = node.matches('.nav') ? [node] : [...node.querySelectorAll('.nav')];
  navs.forEach(bindNav);
  const bars = node.matches('.topbar') ? [node] : [...node.querySelectorAll('.topbar')];
  bars.forEach(bindTopbar);
  if (performance.now() - routeAt < 450) stagger(node);
}

new MutationObserver((list) => {
  for (const m of list) {
    swapIcons(m);
    for (const n of m.addedNodes) {
      if (!(n instanceof Element)) continue;
      if (m.target instanceof Element && m.target.classList.contains('content')) {
        routeAt = performance.now();
        if (!reduce.matches) {
          m.target.classList.remove('page-enter');
          void m.target.offsetWidth;
          m.target.classList.add('page-enter');
        }
      }
      if (n.classList.contains('toast')) haptic(n.classList.contains('toast-error') ? 'error' : n.classList.contains('toast-success') ? 'success' : 'light');
      if (n.classList.contains('modal-layer')) haptic('light');
      scan(n);
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

scan(document.documentElement);
