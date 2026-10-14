// Landing page behaviour: icons, the small-screen menu and the copy buttons.
// The page works without this script; it only adds these conveniences.

import { hydrate } from './shared/icons.js';
import { icon } from './shared/icons.js';
import { copyText } from './shared/ui.js';

hydrate(document);

const menuBtn = document.getElementById('lMenuBtn');
const nav = document.getElementById('lNav');
document.documentElement.classList.add('js');

function setMenu(open) {
  nav.classList.toggle('is-open', open);
  menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  menuBtn.replaceChildren(icon(open ? 'x' : 'menu'));
}
menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
nav.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('is-open')) { setMenu(false); menuBtn.focus(); } });

document.querySelectorAll('.code-copy').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const text = btn.parentElement.querySelector('code').textContent;
    const ok = await copyText(text);
    btn.replaceChildren(icon(ok ? 'check' : 'circle-alert'));
    btn.setAttribute('aria-label', ok ? 'Copied' : 'Copy failed. Select the text and copy it by hand.');
    setTimeout(() => { btn.replaceChildren(icon('copy')); btn.setAttribute('aria-label', btn.dataset.copy === 'curl' ? 'Copy the request' : 'Copy the payload'); }, 1800);
  });
});
