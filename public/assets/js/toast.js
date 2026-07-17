/* ADVIX-MD — tiny shared toast helper. No dependencies. */
function advixToast(message, type){
  let el = document.getElementById('advix-toast');
  if(!el){
    el = document.createElement('div');
    el.id = 'advix-toast';
    el.className = 'toast';
    el.innerHTML = '<i data-icon="alert" data-cls="hide-mobile"></i><span class="msg"></span>';
    document.body.appendChild(el);
  }
  el.className = 'toast show ' + (type === 'err' ? 'err' : 'ok');
  const iconEl = el.querySelector('[data-icon]');
  iconEl.setAttribute('data-icon', type === 'err' ? 'alert' : 'check');
  iconEl.__hydrated = false;
  iconEl.innerHTML = '';
  advixHydrateIcons(el);
  el.querySelector('.msg').textContent = message;
  clearTimeout(window.__advixToastTimer);
  window.__advixToastTimer = setTimeout(()=> el.classList.remove('show'), 3200);
}
