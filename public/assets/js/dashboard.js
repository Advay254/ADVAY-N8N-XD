'use strict';
/* ADVIX-MD — dashboard behavior. No framework, no build step. */

// ── fetch helper (cookie auth is automatic, same-origin) ──────────────
async function api(path, opts) {
  const res = await fetch(path, Object.assign({ credentials: 'same-origin' }, opts || {}));
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON response */ }
  if (res.status === 401) { window.location.href = '/login'; throw new Error('Session expired'); }
  return data || { success: false, error: `HTTP ${res.status}` };
}
async function apiPost(path, body) {
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}
async function apiPut(path, body) {
  return api(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}
async function apiDelete(path) {
  return api(path, { method: 'DELETE' });
}

// ── button loading state (click feedback for every async action) ─────
async function withLoading(btn, run, loadingLabel) {
  if (!btn || btn.__busy) return;
  btn.__busy = true;
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="btn-spinner"></span>${loadingLabel ? `<span>${loadingLabel}</span>` : ''}`;
  try {
    await run();
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
    btn.__busy = false;
  }
}

// ── tabs ────────────────────────────────────────────────────────────
const TABS = ['overview','pairing','chats','contacts','groups','status','docs','settings'];
function activateTab(name) {
  if (!TABS.includes(name)) name = 'overview';
  document.querySelectorAll('.tab').forEach(el => el.classList.toggle('active', el.getAttribute('data-pane') === name));
  document.querySelectorAll('.sidebar a, .mobilenav a').forEach(el => el.classList.toggle('active', el.getAttribute('data-tab') === name));
  history.replaceState(null, '', `?tab=${name}`);
  if (name === 'overview') loadOverview();
  if (name === 'chats')    loadChats();
  if (name === 'contacts') loadContacts();
  if (name === 'docs')     renderDocs();
  if (name === 'settings') loadSettings();
}
document.querySelectorAll('[data-tab]').forEach(el => {
  el.addEventListener('click', e => { e.preventDefault(); activateTab(el.getAttribute('data-tab')); });
});
document.querySelectorAll('[data-tab-link]').forEach(el => {
  el.addEventListener('click', e => { e.preventDefault(); activateTab(el.getAttribute('data-tab-link')); });
});

// ── logout ──────────────────────────────────────────────────────────
async function doLogout(btn) {
  await withLoading(btn, async () => {
    await apiPost('/auth/logout', {});
    window.location.href = '/';
  }, null);
}
document.getElementById('logoutBtn').addEventListener('click', (e) => doLogout(e.currentTarget));
document.getElementById('settingsLogoutBtn').addEventListener('click', (e) => doLogout(e.currentTarget));

// ── top bar live status (always polling, any tab) ──────────────────
function setDot(el, status) {
  el.className = 'dot ' + (status === 'connected' ? 'on' : status === 'connecting' ? 'busy' : 'off');
}
async function pollTopStatus() {
  try {
    const r = await fetch('/health');
    const d = await r.json();
    setDot(document.getElementById('topDot'), d.status);
    document.getElementById('topStatus').textContent =
      d.status === 'connected' ? 'Connected' : d.status === 'connecting' ? 'Connecting…' : 'Disconnected';
  } catch {
    document.getElementById('topStatus').textContent = 'Unreachable';
  }
}
pollTopStatus(); setInterval(pollTopStatus, 6000);

// ── OVERVIEW ────────────────────────────────────────────────────────
let lastSessionData = null;
async function loadOverview() {
  const d = await api('/session');
  if (!d.success) return;
  lastSessionData = d.session;
  const s = d.session;
  setDot(document.getElementById('ovDot'), s.status);
  document.getElementById('ovStatus').textContent = s.status;
  document.getElementById('ovUser').textContent = s.user ? `${s.user.name || 'Unknown'} (${s.user.phone || s.user.id || ''})` : '—';
  document.getElementById('ovUptime').textContent = s.uptimeHuman || '—';
  document.getElementById('ovMem').textContent = s.memory ? s.memory.rss : '—';
  document.getElementById('ovNode').textContent = s.node || '—';
  document.getElementById('ovDb').textContent = s.config && s.config.databaseEnabled ? 'Postgres' : 'Local file';
}
document.getElementById('refreshOverviewBtn').addEventListener('click', loadOverview);
document.getElementById('saveStoreBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const d = await apiPost('/session/save', {});
  advixToast(d.success ? 'Store flushed to disk.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Saving…'));
document.getElementById('waLogoutBtn').addEventListener('click', (e) => {
  if (!confirm('This disconnects the WhatsApp session entirely. You will need to re-pair. Continue?')) return;
  withLoading(e.currentTarget, async () => {
    const d = await apiPost('/session/logout', {});
    advixToast(d.success ? 'WhatsApp session cleared.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
    await loadOverview();
  }, 'Logging out…');
});

// ── PAIRING ─────────────────────────────────────────────────────────
let pairTimerInt = null;
function showPairStep(n) {
  document.querySelectorAll('.pair-step').forEach(el => el.classList.remove('active'));
  document.getElementById(`pairStep${n}`).classList.add('active');
}
function startPairTimer() {
  let secs = 160;
  document.getElementById('pairTimer').textContent = secs;
  clearInterval(pairTimerInt);
  pairTimerInt = setInterval(() => {
    secs -= 1;
    document.getElementById('pairTimer').textContent = Math.max(secs, 0);
    if (secs <= 0) clearInterval(pairTimerInt);
  }, 1000);
}
document.getElementById('pairGenBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const phone = document.getElementById('pairPhone').value.replace(/\D/g, '');
  const errEl = document.getElementById('pairErr1');
  errEl.style.display = 'none';
  if (!phone || phone.length < 7) {
    errEl.textContent = 'Enter a full number with country code (e.g. 254703454155).';
    errEl.style.display = 'block';
    return;
  }
  const d = await apiPost('/pair/code', { phone });
  if (!d.success) { errEl.textContent = d.error || 'Failed to generate code.'; errEl.style.display = 'block'; return; }
  document.getElementById('pairCode').textContent = d.code;
  showPairStep(2);
  startPairTimer();
  pollPairStatus();
}, 'Generating…'));
document.getElementById('pairBackBtn').addEventListener('click', () => { clearInterval(pairTimerInt); showPairStep(1); });
document.getElementById('copySidBtn').addEventListener('click', async () => {
  const text = document.getElementById('sidText').textContent;
  try { await navigator.clipboard.writeText(text); advixToast('SESSION_ID copied.', 'ok'); }
  catch { advixToast('Could not copy — select the text manually.', 'err'); }
});
let pairPollActive = false;
async function pollPairStatus() {
  if (pairPollActive) return;
  pairPollActive = true;
  const iv = setInterval(async () => {
    const d = await api('/pair/status');
    if (d.status === 'connected') {
      clearInterval(iv); pairPollActive = false; clearInterval(pairTimerInt);
      const sid = await api('/pair/session');
      if (sid.success) {
        document.getElementById('sidText').textContent = sid.sessionId;
        showPairStep(3);
        pollTopStatus();
      }
    }
  }, 3000);
}

// ── CHATS ───────────────────────────────────────────────────────────
function initials(str) {
  return (str || '?').trim().split(/\s+/).slice(0,2).map(w => w[0]).join('').toUpperCase();
}
function renderChats(chats) {
  const root = document.getElementById('chatsList');
  if (!chats || !chats.length) { root.innerHTML = '<div class="list-empty">No chats found yet.</div>'; return; }
  root.innerHTML = chats.map(c => {
    const name = c.name || c.jid || c.id || 'Unknown';
    const unread = c.unreadCount ? `<span class="badge badge-signal">${c.unreadCount}</span>` : '';
    return `<div class="list-item">
      <div class="avatar">${initials(name)}</div>
      <div class="meta"><div class="name">${escapeHtml(name)}</div><div class="sub">${escapeHtml(c.jid || c.id || '')}</div></div>
      ${unread}
    </div>`;
  }).join('');
}
async function loadChats() {
  document.getElementById('chatsList').innerHTML = '<div class="list-empty">Loading…</div>';
  const d = await api('/chats?limit=50');
  renderChats(d.success ? d.chats : []);
}
document.getElementById('refreshChatsBtn').addEventListener('click', loadChats);
document.getElementById('sendBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const to = document.getElementById('sendTo').value.trim();
  const text = document.getElementById('sendText').value.trim();
  if (!to || !text) return advixToast('Enter both a recipient and a message.', 'err');
  const d = await apiPost('/send/text', { to, text });
  advixToast(d.success ? 'Message sent.' : (d.error || 'Send failed.'), d.success ? 'ok' : 'err');
  if (d.success) document.getElementById('sendText').value = '';
}, 'Sending…'));

// ── CONTACTS ────────────────────────────────────────────────────────
function renderContacts(contacts) {
  const root = document.getElementById('contactsList');
  if (!contacts || !contacts.length) { root.innerHTML = '<div class="list-empty">No contacts found yet.</div>'; return; }
  root.innerHTML = contacts.map(c => {
    const name = c.name || c.notify || c.jid || c.id || 'Unknown';
    return `<div class="list-item">
      <div class="avatar">${initials(name)}</div>
      <div class="meta"><div class="name">${escapeHtml(name)}</div><div class="sub">${escapeHtml(c.jid || c.id || '')}</div></div>
    </div>`;
  }).join('');
}
let contactsCache = [];
async function loadContacts() {
  document.getElementById('contactsList').innerHTML = '<div class="list-empty">Loading…</div>';
  const d = await api('/contacts?limit=200');
  contactsCache = d.success ? (d.contacts || []) : [];
  renderContacts(contactsCache);
}
document.getElementById('refreshContactsBtn').addEventListener('click', loadContacts);
document.getElementById('contactSearch').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  if (!q) return renderContacts(contactsCache);
  renderContacts(contactsCache.filter(c =>
    (c.name || '').toLowerCase().includes(q) ||
    (c.notify || '').toLowerCase().includes(q) ||
    (c.jid || c.id || '').toLowerCase().includes(q)));
});

document.getElementById('checkNumberBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const raw = document.getElementById('checkNumber').value.trim();
  const out = document.getElementById('checkNumberOut');
  out.innerHTML = '';
  if (!raw) { advixToast('Enter a number first.', 'err'); return; }
  const d = await api(`/contacts/${encodeURIComponent(raw)}/exists`);
  if (!d.success) { out.innerHTML = `<span style="color:var(--danger)">${escapeHtml(d.error || 'Check failed.')}</span>`; return; }
  out.innerHTML = d.registered
    ? `<span class="badge badge-privilege"><i data-icon="check"></i>Registered on WhatsApp</span>`
    : `<span class="badge badge-danger"><i data-icon="close"></i>Not on WhatsApp</span>`;
  advixHydrateIcons(out);
}, 'Checking…'));

// ── GROUPS ──────────────────────────────────────────────────────────
document.getElementById('grpCreateBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const subject = document.getElementById('grpSubject').value.trim();
  const participants = document.getElementById('grpParticipants').value.split(',').map(s => s.trim()).filter(Boolean);
  if (!subject || !participants.length) return advixToast('Enter a group name and at least one participant.', 'err');
  const d = await apiPost('/groups', { subject, participants });
  advixToast(d.success ? 'Group created.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Creating…'));
let currentGroupId = null;
document.getElementById('grpLookupBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const id = document.getElementById('grpLookupId').value.trim();
  if (!id) return advixToast('Paste a group ID first.', 'err');
  const d = await api(`/groups/${encodeURIComponent(id)}`);
  if (!d.success) { advixToast(d.error || 'Group not found.', 'err'); return; }
  currentGroupId = id;
  document.getElementById('grpDetail').style.display = 'block';
  document.getElementById('grpName').textContent = d.group?.subject || d.subject || '—';
  document.getElementById('grpCount').textContent = (d.group?.participants || d.participants || []).length || '—';
  document.getElementById('grpInviteOut').textContent = '';
}, 'Looking up…'));
document.getElementById('grpRenameBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  if (!currentGroupId) return;
  const subject = document.getElementById('grpNewSubject').value.trim();
  if (!subject) return advixToast('Enter a new name first.', 'err');
  const d = await apiPut(`/groups/${encodeURIComponent(currentGroupId)}/subject`, { subject });
  advixToast(d.success ? 'Group renamed.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Saving…'));
document.getElementById('grpInviteBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  if (!currentGroupId) return;
  const d = await api(`/groups/${encodeURIComponent(currentGroupId)}/invite`);
  document.getElementById('grpInviteOut').textContent = d.success ? (d.inviteLink || d.invite || JSON.stringify(d)) : (d.error || 'Failed.');
}, 'Fetching…'));
document.getElementById('grpLeaveBtn').addEventListener('click', (e) => {
  if (!currentGroupId) return;
  if (!confirm('Leave this group?')) return;
  withLoading(e.currentTarget, async () => {
    const d = await apiDelete(`/groups/${encodeURIComponent(currentGroupId)}/leave`);
    advixToast(d.success ? 'Left the group.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
  }, 'Leaving…');
});

// ── STATUS (stories) ────────────────────────────────────────────────
document.getElementById('statusColor').addEventListener('input', (e) => {
  document.getElementById('statusColorVal').textContent = e.target.value;
});
document.getElementById('statusPostBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const text = document.getElementById('statusText').value.trim();
  const backgroundColor = document.getElementById('statusColor').value;
  if (!text) return advixToast('Enter status text first.', 'err');
  const d = await apiPost('/status/text', { text, backgroundColor });
  advixToast(d.success ? 'Status posted.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Posting…'));

// ── DOCUMENTATION ───────────────────────────────────────────────────
let docsRendered = false;
function renderDocs() {
  if (docsRendered) return;
  docsRendered = true;
  const origin = window.location.origin;
  const root = document.getElementById('docsRoot');
  root.innerHTML = window.ADVIX_DOCS.map((cat, ci) => {
    const items = cat.items.map((item, ii) => {
      const headerParts = [`-H "Content-Type: application/json"`];
      if (!item.noAuth) headerParts.unshift(`-H "X-API-Key: YOUR_API_KEY"`);
      const bodyPart = item.body ? ` \\\n  -d '${JSON.stringify(item.body)}'` : '';
      const curl = `curl -X ${item.method} "${origin}${item.path}" \\\n  ${headerParts.join(' \\\n  ')}${bodyPart}`;
      const id = `doc-${ci}-${ii}`;
      return `<div class="snippet">
        <div class="lbl">${item.method} ${escapeHtml(item.path)}</div>
        <pre id="${id}">${escapeHtml(curl)}</pre>
        <button class="copy-ic" data-copy="${id}" aria-label="Copy"><i data-icon="copy"></i></button>
      </div>`;
    }).join('');
    return `<div class="card doc-cat" data-cat="${ci}">
      <div class="doc-cat-head" data-toggle="${ci}">
        <h3>${escapeHtml(cat.category)}</h3>
        <i data-icon="chevronRight" class="chev"></i>
      </div>
      <div class="doc-cat-body">${items}</div>
    </div>`;
  }).join('');

  root.querySelectorAll('.doc-cat-head').forEach(el => {
    el.addEventListener('click', () => el.parentElement.classList.toggle('open'));
  });
  root.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const text = document.getElementById(btn.getAttribute('data-copy')).textContent;
      try { await navigator.clipboard.writeText(text); advixToast('Copied.', 'ok'); }
      catch { advixToast('Could not copy.', 'err'); }
    });
  });
  advixHydrateIcons(root);
  if (root.children[0]) root.children[0].classList.add('open');
}

// ── SETTINGS ────────────────────────────────────────────────────────
async function loadSettings() {
  const d = lastSessionData ? { success: true, session: lastSessionData } : await api('/session');
  if (!d.success) return;
  const c = d.session.config || {};
  document.getElementById('setBotName').textContent = c.botName || '—';
  document.getElementById('setBaseUrl').textContent = c.baseUrl || '—';
  document.getElementById('setOwner').textContent = c.ownerNumber || 'Not set';
  document.getElementById('setWebhook').textContent = c.webhookConfigured ? 'Yes' : 'Not set';
  document.getElementById('setDb').textContent = c.databaseEnabled ? 'Postgres (persistent)' : 'Local file (ephemeral on some hosts)';
}

// ── util ────────────────────────────────────────────────────────────
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

// ── boot ────────────────────────────────────────────────────────────
(function boot(){
  const params = new URLSearchParams(window.location.search);
  activateTab(params.get('tab') || 'overview');
})();
