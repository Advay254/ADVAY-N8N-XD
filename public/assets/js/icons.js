/* ADVIX-MD — hand-built line-icon set.
   No emojis, no external CDN. Each entry is the INNER markup of a 24x24
   viewBox SVG; stroke/fill styling comes from the shared .icon CSS class.
   Usage: <i data-icon="menu"></i>  →  hydrated into an inline <svg> on load. */

window.ADVIX_ICONS = {
  menu:        '<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>',
  close:       '<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>',
  chevronRight:'<polyline points="9,5 16,12 9,19"/>',
  chevronDown: '<polyline points="5,9 12,16 19,9"/>',
  chevronLeft: '<polyline points="15,5 8,12 15,19"/>',
  message:     '<rect x="3.5" y="5" width="17" height="12" rx="3"/><polyline points="8,17 8,20.5 12,17"/>',
  link:        '<circle cx="8" cy="12" r="4"/><circle cx="16" cy="12" r="4"/><line x1="10.5" y1="12" x2="13.5" y2="12"/>',
  copy:        '<rect x="9" y="9" width="11" height="11" rx="2"/><rect x="4" y="4" width="11" height="11" rx="2" opacity=".55"/>',
  check:       '<polyline points="5,13 10,18 19,7"/>',
  alert:       '<path d="M12 3 L21 19 L3 19 Z"/><line x1="12" y1="9.5" x2="12" y2="13.5"/><circle cx="12" cy="16.4" r=".6" fill="currentColor" stroke="none"/>',
  image:       '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><polyline points="21,15 15,9 6,18"/>',
  video:       '<rect x="3" y="6" width="12" height="12" rx="2"/><polygon points="15,10 21,7 21,17 15,14"/>',
  mic:         '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
  file:        '<path d="M6 3h9l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><polyline points="15,3 15,8 20,8"/>',
  heart:       '<path d="M12 20 C4 14,2 9,6 6 C9 4,12 6.5,12 8.5 C12 6.5,15 4,18 6 C22 9,20 14,12 20 Z"/>',
  mapPin:      '<path d="M12 21 C12 21,5 13.5,5 9 a7 7 0 0 1 14 0 C19 13.5,12 21,12 21 Z"/><circle cx="12" cy="9" r="2.3"/>',
  contact:     '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.2"/><path d="M6 16c0-2 1.5-3 3-3s3 1 3 3"/><line x1="14" y1="9" x2="18" y2="9"/><line x1="14" y1="13" x2="18" y2="13"/>',
  poll:        '<line x1="5" y1="20" x2="5" y2="12"/><line x1="12" y1="20" x2="12" y2="7"/><line x1="19" y1="20" x2="19" y2="15"/><line x1="3" y1="20" x2="21" y2="20"/>',
  more:        '<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  eye:         '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:      '<path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6 0 10 7 10 7a17.9 17.9 0 0 1-3.2 4.1M6.5 6.6C4 8.3 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 4.4-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  users:       '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.5 2.5-6 6-6s6 2.5 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 13.2c2.6.4 4.5 2.4 4.5 5.3"/>',
  camera:      '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7l1.5-2.5h5L16 7"/><circle cx="12" cy="13.5" r="3.5"/>',
  settings:    '<circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.9" y1="4.9" x2="7" y2="7"/><line x1="17" y1="17" x2="19.1" y2="19.1"/><line x1="4.9" y1="19.1" x2="7" y2="17"/><line x1="17" y1="7" x2="19.1" y2="4.9"/>',
  logout:      '<path d="M9 4H4v16h5"/><polyline points="15,16 20,12 15,8"/><line x1="20" y1="12" x2="8" y2="12"/>',
  grid:        '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>',
  book:        '<path d="M4 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4z"/><path d="M20 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8z"/>',
  refresh:     '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><polyline points="18,3 18,7 14,7"/><polyline points="6,21 6,17 10,17"/>',
  send:        '<polygon points="3,11 21,3 13,21 11,13 3,11"/>',
  externalLink:'<path d="M14 4h6v6"/><line x1="20" y1="4" x2="11" y2="13"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  activity:    '<polyline points="3,12 8,12 10,6 14,18 16,12 21,12"/>',
  clock:       '<circle cx="12" cy="12" r="9"/><polyline points="12,7 12,12 16,14"/>',
  database:    '<path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  smartphone:  '<rect x="7" y="2" width="10" height="20" rx="2"/><line x1="11" y1="18" x2="13" y2="18"/>',
  arrowRight:  '<line x1="4" y1="12" x2="20" y2="12"/><polyline points="14,6 20,12 14,18"/>',
  lock:        '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  key:         '<circle cx="8" cy="15" r="4"/><line x1="11.5" y1="11.5" x2="21" y2="2"/><line x1="17" y1="6" x2="20" y2="9"/><line x1="14" y1="9" x2="17" y2="12"/>',
  shield:      '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  trash:       '<line x1="5" y1="7" x2="19" y2="7"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M7 7l1 13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-13"/>',
  plug:        '<line x1="12" y1="2" x2="12" y2="8"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><line x1="9" y1="18" x2="9" y2="22"/><line x1="15" y1="18" x2="15" y2="22"/>',
  pulse:       '<circle cx="12" cy="12" r="9"/><polyline points="8,12 10.5,12 12,9 14,15 15.5,12 16,12"/>',
  brain:       '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 2.8V12a3 3 0 0 0 2 2.8V17a3 3 0 0 0 3 3h1V4z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 2.8V12a3 3 0 0 1-2 2.8V17a3 3 0 0 1-3 3h-1V4z"/><line x1="12" y1="4" x2="12" y2="20"/>',
  star:        '<polygon points="12,3 14.7,9 21,9.8 16.3,14 17.7,20.2 12,17 6.3,20.2 7.7,14 3,9.8 9.3,9"/>',
  user:        '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-4 3-6.5 7-6.5s7 2.5 7 6.5"/>',
  terminal:    '<rect x="3" y="4" width="18" height="16" rx="2"/><polyline points="7,9 11,12 7,15"/><line x1="12" y1="15" x2="17" y2="15"/>',
  globe:       '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><line x1="3" y1="12" x2="21" y2="12"/>',
  layers:      '<polygon points="12,3 21,8 12,13 3,8"/><polyline points="3,13 12,18 21,13"/><polyline points="3,17.5 12,22.5 21,17.5"/>',
  gitBranch:   '<line x1="7" y1="3" x2="7" y2="15"/><circle cx="7" cy="18" r="2.2"/><circle cx="7" cy="6" r="2.2"/><circle cx="17" cy="9" r="2.2"/><path d="M17 11.2V13a4 4 0 0 1-4 4H9.2"/>',
  download:    '<path d="M12 3v13"/><polyline points="7,11 12,16 17,11"/><path d="M4 18v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
  package:     '<path d="M12 3 20 7.5V16.5L12 21 4 16.5V7.5Z"/><polyline points="4,7.5 12,12 20,7.5"/><line x1="12" y1="12" x2="12" y2="21"/>',
};

function advixHydrateIcons(root){
  (root || document).querySelectorAll('[data-icon]').forEach(el=>{
    const name = el.getAttribute('data-icon');
    const inner = window.ADVIX_ICONS[name];
    if(!inner || el.__hydrated) return;
    el.__hydrated = true;
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('class', 'icon ' + (el.getAttribute('data-cls') || ''));
    svg.innerHTML = inner;
    el.appendChild(svg);
  });
}

document.addEventListener('DOMContentLoaded', () => advixHydrateIcons());
