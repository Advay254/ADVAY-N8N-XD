'use strict';
/* ADVIX-MD — dashboard behavior. No framework, no build step. */

// Path the login page and dashboard live under (ADMIN_PATH, or empty).
const BASE = (document.querySelector('meta[name="advix-base"]') || {}).content || '';

// The session ended (6 hours after sign-in, or signed out elsewhere): go to the
// login page, which shows a short message.
let leaving = false;
function sessionEnded() {
  if (leaving) return;
  leaving = true;
  window.location.href = `${BASE}/login?reason=expired`;
}

// ── fetch helper (cookie auth is automatic, same-origin) ──────────────
// Every request carries the custom header the server requires on
// state-changing admin requests.
async function api(path, opts) {
  const o = opts || {};
  const headers = Object.assign({ 'X-ADVIX-Admin': '1' }, o.headers || {});
  // A request that never answers must not leave a button or panel loading forever.
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 25000) : null;
  let res;
  try {
    res = await fetch(path, Object.assign({ credentials: 'same-origin' }, o, ctl ? { signal: ctl.signal } : {}, { headers }));
  } catch (err) {
    return { success: false, error: err && err.name === 'AbortError' ? 'The server did not answer in time. Try again.' : 'Could not reach the server. Check the connection and try again.' };
  } finally { if (timer) clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON response */ }
  if (res.status === 401) { sessionEnded(); throw new Error('Session ended'); }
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

// The login lasts exactly 6 hours from sign-in. Send the person to the login
// page the moment it ends, instead of leaving broken screens.
(async function watchSession() {
  try {
    const d = await (await fetch(`${BASE}/auth/status`, { credentials: 'same-origin' })).json();
    if (!d.authenticated) return sessionEnded();
    const ms = d.expiresAt - Date.now();
    if (ms > 0) setTimeout(sessionEnded, Math.min(ms, 2 ** 31 - 1));
  } catch { /* the API calls will notice */ }
})();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    fetch(`${BASE}/auth/status`, { credentials: 'same-origin' }).then(r => r.json())
      .then(d => { if (!d.authenticated) sessionEnded(); }).catch(() => {});
  }
});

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
const TABS = ['overview','sessions','chats','contacts','groups','status','docs','settings'];
function activateTab(name) {
  if (!TABS.includes(name)) name = 'overview';
  document.querySelectorAll('.tab').forEach(el => el.classList.toggle('active', el.getAttribute('data-pane') === name));
  document.querySelectorAll('.sidebar a, .mobilenav a').forEach(el => el.classList.toggle('active', el.getAttribute('data-tab') === name));
  history.replaceState(null, '', `?tab=${name}`);
  if (name === 'overview') loadOverview();
  if (name === 'sessions') { showSessionsList(); loadSessions(); }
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
    await apiPost(`${BASE}/auth/logout`, {});
    window.location.href = `${BASE}/login`;
  }, null);
}
document.getElementById('logoutBtn').addEventListener('click', (e) => doLogout(e.currentTarget));
document.getElementById('settingsLogoutBtn').addEventListener('click', (e) => doLogout(e.currentTarget));

// ── connections: list, selector, scoping ───────────────────────────
// The dashboard names the connection explicitly through the /sessions/<name>/
// prefix. Chats, Contacts, Groups, Status and Overview act on the connection
// chosen in the top bar.
let conns = [];
let currentConn = null;
let connMeta = { maxConnections: 3, eventTypes: [], noisyEvents: [], database: null, limits: { maxMediaMbCeiling: 50, maxMediaMbDefault: 20 } };

function scoped(path) {
  return currentConn ? `/sessions/${encodeURIComponent(currentConn)}${path}` : null;
}
function needConn() {
  if (currentConn) return false;
  advixToast('Create or select a connection first (Connections tab).', 'err');
  return true;
}
function currentConnObj() { return conns.find(c => c.name === currentConn) || null; }

function renderConnSelect() {
  const sel = document.getElementById('connSelect');
  let saved = null;
  try { saved = localStorage.getItem('advix_conn'); } catch { /* storage blocked */ }
  if (!currentConn || !conns.some(c => c.name === currentConn)) {
    currentConn = (conns.find(c => c.name === saved) || conns[0] || {}).name || null;
  }
  sel.innerHTML = conns.length
    ? conns.map(c => `<option value="${escapeHtml(c.name)}"${c.name === currentConn ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('')
    : '<option value="">No connections</option>';
  sel.disabled = !conns.length;
}
document.getElementById('connSelect').addEventListener('change', (e) => {
  currentConn = e.target.value || null;
  try { localStorage.setItem('advix_conn', currentConn || ''); } catch { /* ignore */ }
  contactsCache = [];
  pollTopStatus();
  const active = document.querySelector('.tab.active');
  if (active) activateTab(active.getAttribute('data-pane'));
});

async function refreshConnections() {
  const d = await api('/sessions');
  if (d.success) {
    conns = d.connections || [];
    connMeta = { maxConnections: d.maxConnections, eventTypes: d.eventTypes || [], noisyEvents: d.noisyEvents || [], database: d.database,
      limits: d.limits || connMeta.limits };
    renderConnSelect();
  }
  return d;
}

// ── database banner + top bar (always polling, any tab) ─────────────
function setDot(el, status) {
  el.className = 'dot ' + (status === 'connected' ? 'on' : status === 'connecting' ? 'busy' : 'off');
}
function renderDbBanner(db) {
  const el = document.getElementById('dbBanner');
  if (!db || (db.state === 'ready' && !db.slow)) { el.style.display = 'none'; return; }
  el.classList.toggle('warn', db.state === 'ready' || db.state === 'connecting');
  el.style.display = 'block';
  if (db.state === 'ready') {
    el.textContent = `The database is responding slowly (${db.latencyMs} ms). Actions may take longer than usual.`;
  } else if (db.state === 'connecting') {
    el.textContent = 'Connecting to the database. The dashboard is available, but connections and settings will load once it is ready.';
  } else {
    el.textContent = `Database connection failing: ${db.reason || 'unknown reason'}. Retrying automatically; check the Render logs for the exact error.`;
  }
}
async function pollTopStatus() {
  try {
    const h = await (await fetch('/health')).json();
    renderDbBanner(h.database);
    if (h.database && h.database.state === 'ready') await refreshConnections();
    const c = currentConnObj();
    const status = c ? c.status : 'disconnected';
    setDot(document.getElementById('topDot'), status);
    document.getElementById('topStatus').textContent =
      !c ? 'No connection' : status === 'connected' ? 'Connected' : status === 'connecting' ? 'Connecting…' : status === 'standby' ? 'Standby' : 'Disconnected';
  } catch {
    document.getElementById('topStatus').textContent = 'Unreachable';
  }
}
pollTopStatus(); setInterval(pollTopStatus, 6000);

// ── OVERVIEW ────────────────────────────────────────────────────────
let lastSessionData = null;
async function loadOverview() {
  if (!scoped('/session')) { await refreshConnections(); }
  const url = scoped('/session');
  if (!url) {
    ['ovStatus','ovUser','ovUptime','ovMem','ovNode','ovDb'].forEach(id => { document.getElementById(id).textContent = '—'; });
    setDot(document.getElementById('ovDot'), 'disconnected');
    return;
  }
  const d = await api(url);
  if (!d.success) return;
  lastSessionData = d.session;
  const s = d.session;
  setDot(document.getElementById('ovDot'), s.status);
  document.getElementById('ovStatus').textContent = s.status;
  document.getElementById('ovUser').textContent = s.user ? `${s.user.name || 'Unknown'} (${s.user.phone || s.user.id || ''})` : '—';
  document.getElementById('ovUptime').textContent = s.uptimeHuman || '—';
  document.getElementById('ovMem').textContent = s.memory ? s.memory.rss : '—';
  document.getElementById('ovNode').textContent = s.node || '—';
  document.getElementById('ovDb').textContent = s.config ? s.config.databaseState : '—';
}
document.getElementById('refreshOverviewBtn').addEventListener('click', loadOverview);
document.getElementById('waLogoutBtn').addEventListener('click', (e) => {
  if (needConn()) return;
  if (!confirm(`Unlink "${currentConn}" from WhatsApp? You will need to link it again with a new pairing code.`)) return;
  withLoading(e.currentTarget, async () => {
    const d = await apiPost(scoped('/session/logout'), {});
    advixToast(d.success ? 'Connection unlinked.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
    await refreshConnections();
    await loadOverview();
  }, 'Unlinking…');
});

// ── CONNECTIONS ─────────────────────────────────────────────────────
let currentPairConn = null;
function pairUrl(suffix) { return `/sessions/${encodeURIComponent(currentPairConn)}/pair${suffix}`; }

function showView(name) {
  document.getElementById('sessionsListView').style.display = name === 'list' ? '' : 'none';
  document.getElementById('sessionsPairView').style.display = name === 'pair' ? '' : 'none';
  document.getElementById('sessionsSettingsView').style.display = name === 'settings' ? '' : 'none';
  if (name !== 'pair') clearInterval(pairTimerInt);
}
function showSessionsList() { showView('list'); }
function showSessionsPairView(name) {
  currentPairConn = name;
  document.getElementById('pairSessionLabel').textContent = name;
  document.getElementById('pairPhone').value = '';
  document.getElementById('pairErr1').style.display = 'none';
  showPairStep(1);
  showView('pair');
}

function sessionStatusBadge(status) {
  const cls = status === 'connected' ? 'badge-privilege' : (status === 'connecting' || status === 'standby') ? 'badge-mute' : 'badge-danger';
  return `<span class="badge ${cls}">${escapeHtml(status)}</span>`;
}

// One-time secrets card. The values are never stored anywhere in the page
// after the person confirms they have saved them.
function showSecrets(connName, apiKey, webhookSecret) {
  document.getElementById('secretsConn').textContent = connName;
  document.getElementById('secretKeyRow').style.display = apiKey ? '' : 'none';
  document.getElementById('secretWhRow').style.display = webhookSecret ? '' : 'none';
  document.getElementById('secretKeyText').textContent = apiKey || '';
  document.getElementById('secretWhText').textContent = webhookSecret || '';
  document.getElementById('secretsCard').style.display = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function hideSecrets() {
  document.getElementById('secretKeyText').textContent = '';
  document.getElementById('secretWhText').textContent = '';
  document.getElementById('secretsCard').style.display = 'none';
}
document.getElementById('secretsDoneBtn').addEventListener('click', hideSecrets);
document.querySelectorAll('[data-copy-secret]').forEach(btn => {
  btn.addEventListener('click', async () => {
    const text = document.getElementById(btn.getAttribute('data-copy-secret')).textContent;
    try { await navigator.clipboard.writeText(text); advixToast('Copied.', 'ok'); }
    catch { advixToast('Could not copy. Select the text manually.', 'err'); }
  });
});

function renderSessions() {
  const root = document.getElementById('sessionsList');
  document.getElementById('maxSessionsLabel').textContent = connMeta.maxConnections;
  document.getElementById('addSessionCard').style.display = conns.length >= connMeta.maxConnections ? 'none' : '';

  if (!conns.length) { root.innerHTML = '<div class="list-empty">No connections yet. Add one above, then link it.</div>'; return; }

  root.innerHTML = conns.map(c => {
    const linked = c.linkState === 'linked';
    const since = c.linkedAt ? `linked ${new Date(c.linkedAt).toLocaleDateString()}` : 'not linked yet';
    const sub = [c.phoneNumber, since, c.webhookUrl ? 'webhook set' : 'no webhook'].filter(Boolean).join(' · ');
    const n = escapeHtml(c.name);
    const linkBtn = linked ? '' : `<button class="btn btn-privilege btn-sm" data-pair="${n}">Link</button>`;
    return `<div class="list-item" style="flex-wrap:wrap;">
      <div class="avatar"><i data-icon="smartphone"></i></div>
      <div class="meta"><div class="name">${n} ${sessionStatusBadge(c.status)}</div><div class="sub">${escapeHtml(sub)}</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${linkBtn}
        <button class="btn btn-ghost btn-sm" data-settings="${n}">Settings</button>
        <button class="btn btn-ghost btn-sm" data-rotkey="${n}">New API key</button>
        <button class="btn btn-ghost btn-sm" data-rotsec="${n}">New signing secret</button>
        <button class="btn btn-danger btn-sm" data-delete="${n}">Delete</button>
      </div>
    </div>`;
  }).join('');
  advixHydrateIcons(root);

  root.querySelectorAll('[data-pair]').forEach(btn =>
    btn.addEventListener('click', () => showSessionsPairView(btn.getAttribute('data-pair'))));
  root.querySelectorAll('[data-settings]').forEach(btn =>
    btn.addEventListener('click', () => openSettings(btn.getAttribute('data-settings'))));
  root.querySelectorAll('[data-rotkey]').forEach(btn => btn.addEventListener('click', (e) => {
    const name = btn.getAttribute('data-rotkey');
    if (!confirm(`Create a new API key for "${name}"? The current key stops working immediately.`)) return;
    withLoading(e.currentTarget, async () => {
      const d = await apiPost(`/sessions/${encodeURIComponent(name)}/rotate-key`, {});
      if (!d.success) return advixToast(d.error || 'Failed.', 'err');
      showSecrets(name, d.apiKey, null);
    }, 'Working…');
  }));
  root.querySelectorAll('[data-rotsec]').forEach(btn => btn.addEventListener('click', (e) => {
    const name = btn.getAttribute('data-rotsec');
    if (!confirm(`Create a new webhook signing secret for "${name}"? Deliveries are signed with the new secret immediately, so update your receiver.`)) return;
    withLoading(e.currentTarget, async () => {
      const d = await apiPost(`/sessions/${encodeURIComponent(name)}/rotate-secret`, {});
      if (!d.success) return advixToast(d.error || 'Failed.', 'err');
      showSecrets(name, null, d.webhookSecret);
    }, 'Working…');
  }));
  root.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', (e) => {
    const name = btn.getAttribute('data-delete');
    if (!confirm(`Delete "${name}"? This unlinks it, removes its credentials and invalidates its API key.`)) return;
    withLoading(e.currentTarget, async () => {
      const d = await apiDelete(`/sessions/${encodeURIComponent(name)}`);
      advixToast(d.success ? 'Connection deleted.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
      if (d.success) loadSessions();
    }, 'Deleting…');
  }));
}

async function loadSessions() {
  document.getElementById('sessionsList').innerHTML = '<div class="list-empty">Loading…</div>';
  const d = await refreshConnections();
  if (!d.success) { document.getElementById('sessionsList').innerHTML = `<div class="list-empty">${escapeHtml(d.error || 'Failed to load connections.')}</div>`; return; }
  renderSessions();
}

document.getElementById('addSessionBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const name = document.getElementById('newSessionName').value.trim();
  const webhookUrl = document.getElementById('newSessionWebhook').value.trim();
  const out = document.getElementById('addSessionOut');
  out.textContent = '';
  if (!name) { advixToast('Enter a connection name.', 'err'); return; }
  const d = await apiPost('/sessions', { name, webhookUrl });
  if (!d.success) { out.innerHTML = `<span style="color:var(--danger)">${escapeHtml(d.error || 'Failed.')}</span>`; return; }
  document.getElementById('newSessionName').value = '';
  document.getElementById('newSessionWebhook').value = '';
  showSecrets(d.connection.name, d.apiKey, d.webhookSecret);
  await loadSessions();
}, 'Adding…'));

document.getElementById('pairBackToListBtn').addEventListener('click', () => { showSessionsList(); loadSessions(); });

// ── Connection settings ─────────────────────────────────────────────
let settingsConn = null;
function openSettings(name) {
  const c = conns.find(x => x.name === name);
  if (!c) return;
  settingsConn = name;
  document.getElementById('connSettingsName').textContent = name;
  document.getElementById('connSettingsWebhook').value = c.webhookUrl || '';
  document.getElementById('connSettingsMedia').checked = !!c.settings.downloadMedia;
  const ceil = connMeta.limits.maxMediaMbCeiling;
  const mb = document.getElementById('connSettingsMaxMb');
  mb.max = ceil;
  mb.value = c.settings.maxMediaMb || connMeta.limits.maxMediaMbDefault;
  document.getElementById('connSettingsMaxCeil').textContent = ceil;
  document.getElementById('connSettingsEvents').innerHTML = connMeta.eventTypes.map(ev => {
    const noisy = connMeta.noisyEvents.includes(ev) ? ' <span class="tag">(noisy)</span>' : '';
    return `<label class="check-row"><input type="checkbox" data-ev="${escapeHtml(ev)}"${c.settings.events.includes(ev) ? ' checked' : ''}/><span class="mono" style="font-size:12.5px;">${escapeHtml(ev)}</span>${noisy}</label>`;
  }).join('');
  showView('settings');
  loadAutoStatus(name);
}
document.getElementById('settingsBackBtn').addEventListener('click', () => { showSessionsList(); loadSessions(); });
document.getElementById('connSettingsSaveBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const events = Array.from(document.querySelectorAll('#connSettingsEvents [data-ev]:checked')).map(el => el.getAttribute('data-ev'));
  const d = await apiPut(`/sessions/${encodeURIComponent(settingsConn)}`, {
    webhookUrl: document.getElementById('connSettingsWebhook').value.trim(),
    settings: {
      events,
      downloadMedia: document.getElementById('connSettingsMedia').checked,
      maxMediaMb: Number(document.getElementById('connSettingsMaxMb').value),
    },
  });
  advixToast(d.success ? 'Settings saved.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
  if (d.success) { showSessionsList(); loadSessions(); }
}, 'Saving…'));

// ── Auto status (inside the connection settings) ────────────────────
function autoStatusUrl(name, suffix) { return `/sessions/${encodeURIComponent(name)}/autostatus${suffix}`; }
let autoStatusSaved = null;   // the settings as last loaded from the server

function fmtWhen(iso) {
  if (!iso) return 'none';
  const d = new Date(iso);
  return isNaN(d) ? 'none' : d.toLocaleString();
}

function renderAutoSummary(d) {
  const el = document.getElementById('asSummary');
  const warn = document.getElementById('asReceiptsWarn');
  if (!d || !d.success) { el.textContent = (d && d.error) || 'Could not load the status.'; warn.style.display = 'none'; return; }
  const lines = [];
  lines.push(d.active
    ? 'Active: yes. Statuses are being viewed automatically.'
    : `Active: no. ${d.reason ? d.reason.text : ''}`);
  lines.push(`Today: ${d.today.views} viewed, ${d.today.likes} liked, ${d.today.skipped} skipped, ${d.today.failed} failed.`);
  lines.push(`Waiting: ${d.pending} to view${d.likesWaiting ? `, ${d.likesWaiting} like${d.likesWaiting === 1 ? '' : 's'} waiting` : ''}.`);
  lines.push(`Next action: ${fmtWhen(d.nextActionAt)}.`);
  el.innerHTML = lines.map(l => `<div>${escapeHtml(l)}</div>`).join('');
  if (d.readReceiptsWarning) { warn.textContent = d.readReceiptsWarning; warn.style.display = 'block'; }
  else warn.style.display = 'none';
}

async function loadAutoStatus(name) {
  document.getElementById('asSummary').textContent = 'Loading…';
  document.getElementById('asReceiptsWarn').style.display = 'none';
  const d = await api(autoStatusUrl(name, '/summary'));
  if (settingsConn !== name) return;
  document.getElementById('asSaveMsg').textContent = '';
  if (!d.success) { renderAutoSummary(d); return; }
  const s = d.settings, c = d.ceilings;
  autoStatusSaved = s;
  document.getElementById('asView').checked = !!s.autoView;
  document.getElementById('asLike').checked = !!s.autoLike;
  document.getElementById('asChance').value = s.likeChance;
  document.getElementById('asChance').max = c.likeChanceMax;
  document.getElementById('asChanceMax').textContent = c.likeChanceMax;
  document.getElementById('asDelay').value = s.maxDelayMinutes;
  document.getElementById('asDelay').min = c.longestDelayMinMinutes;
  document.getElementById('asDelay').max = c.longestDelayMaxMinutes;
  document.getElementById('asDelayMin').textContent = c.longestDelayMinMinutes;
  document.getElementById('asDelayMax').textContent = c.longestDelayMaxMinutes;
  document.getElementById('asStart').value = s.activeStartHour;
  document.getElementById('asEnd').value = s.activeEndHour;
  document.getElementById('asTz').value = s.timezone;
  document.getElementById('asIgnore').value = (s.ignore || []).join('\n');
  renderAutoSummary(d);
}

function browserTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

// First time the feature is switched on, fill in the browser's timezone.
document.getElementById('asView').addEventListener('change', (e) => {
  if (e.target.checked && autoStatusSaved && !autoStatusSaved.timezoneSet) {
    const tz = document.getElementById('asTz');
    if (!tz.value.trim() || tz.value.trim() === 'UTC') tz.value = browserTimezone();
  }
});

document.getElementById('asSaveBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  if (!settingsConn) return;
  const tzField = document.getElementById('asTz').value.trim();
  const body = {
    autoView: document.getElementById('asView').checked,
    autoLike: document.getElementById('asLike').checked,
    likeChance: Number(document.getElementById('asChance').value),
    maxDelayMinutes: Number(document.getElementById('asDelay').value),
    activeStartHour: Number(document.getElementById('asStart').value),
    activeEndHour: Number(document.getElementById('asEnd').value),
    ignore: document.getElementById('asIgnore').value.split(/[\r\n,]+/).map(x => x.trim()).filter(Boolean),
  };
  // The timezone is sent when it was chosen, or when the feature is switched on for the first time.
  if (tzField && (!autoStatusSaved || tzField !== autoStatusSaved.timezone || autoStatusSaved.timezoneSet || body.autoView)) body.timezone = tzField;
  if (body.autoView && !tzField) body.timezone = browserTimezone();
  const msg = document.getElementById('asSaveMsg');
  msg.style.color = 'var(--paper)';
  msg.textContent = 'Saving…';
  const d = await apiPut(autoStatusUrl(settingsConn, '/settings'), body);
  const ok = !!(d && d.success);
  msg.style.color = ok ? '#25D366' : '#ff6b6b';
  msg.textContent = ok ? `Saved at ${new Date().toLocaleTimeString()}.` : ((d && d.error) || 'Could not save.');
  advixToast(ok ? 'Auto status saved.' : ((d && d.error) || 'Failed.'), ok ? 'ok' : 'err');
  if (ok) loadAutoStatus(settingsConn).catch(() => {});
}, 'Saving…'));

// ── PAIRING (scoped to the connection being linked) ─────────────────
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
    errEl.textContent = 'Enter a full number with country code (e.g. 1234567890).';
    errEl.style.display = 'block';
    return;
  }
  const d = await apiPost(pairUrl('/code'), { phone });
  if (!d.success) { errEl.textContent = d.error || 'Failed to generate code.'; errEl.style.display = 'block'; return; }
  document.getElementById('pairCode').textContent = d.code;
  showPairStep(2);
  startPairTimer();
  pollPairStatus();
}, 'Generating…'));
document.getElementById('pairBackBtn').addEventListener('click', () => { clearInterval(pairTimerInt); showPairStep(1); });
let pairPollActive = false;
async function pollPairStatus() {
  if (pairPollActive) return;
  pairPollActive = true;
  const iv = setInterval(async () => {
    const d = await api(pairUrl('/status'));
    if (d.status === 'connected') {
      clearInterval(iv); pairPollActive = false; clearInterval(pairTimerInt);
      showPairStep(3);
      pollTopStatus();
      loadSessions();
    } else if (document.getElementById('sessionsPairView').style.display === 'none') {
      clearInterval(iv); pairPollActive = false;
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
    const unread = Number(c.unreadCount) > 0 ? `<span class="badge badge-signal">${escapeHtml(Number(c.unreadCount))}</span>` : '';
    return `<div class="list-item">
      <div class="avatar">${escapeHtml(initials(name))}</div>
      <div class="meta"><div class="name">${escapeHtml(name)}</div><div class="sub">${escapeHtml(c.jid || c.id || '')}</div></div>
      ${unread}
    </div>`;
  }).join('');
}
async function loadChats() {
  document.getElementById('chatsList').innerHTML = '<div class="list-empty">Loading…</div>';
  if (!currentConn) { renderChats([]); return; }
  const d = await api(scoped('/chats?limit=50'));
  renderChats(d.success ? d.chats : []);
}
document.getElementById('refreshChatsBtn').addEventListener('click', loadChats);
document.getElementById('sendBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const to = document.getElementById('sendTo').value.trim();
  const text = document.getElementById('sendText').value.trim();
  if (needConn()) return;
  if (!to || !text) return advixToast('Enter both a recipient and a message.', 'err');
  const d = await apiPost(scoped('/send/text'), { to, text });
  advixToast(d.success ? (d.queued ? 'Message queued: ' + (d.reason || 'it will be sent shortly.') : 'Message sent.') : (d.error || 'Send failed.'), d.success ? 'ok' : 'err');
  if (d.success) document.getElementById('sendText').value = '';
}, 'Sending…'));

// ── CONTACTS ────────────────────────────────────────────────────────
function renderContacts(contacts) {
  const root = document.getElementById('contactsList');
  if (!contacts || !contacts.length) { root.innerHTML = '<div class="list-empty">No contacts found yet.</div>'; return; }
  root.innerHTML = contacts.map(c => {
    const name = c.name || c.notify || c.jid || c.id || 'Unknown';
    return `<div class="list-item">
      <div class="avatar">${escapeHtml(initials(name))}</div>
      <div class="meta"><div class="name">${escapeHtml(name)}</div><div class="sub">${escapeHtml(c.jid || c.id || '')}</div></div>
    </div>`;
  }).join('');
}
let contactsCache = [];
async function loadContacts() {
  document.getElementById('contactsList').innerHTML = '<div class="list-empty">Loading…</div>';
  if (!currentConn) { contactsCache = []; renderContacts([]); return; }
  const d = await api(scoped('/contacts?limit=200'));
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
  if (needConn()) return;
  if (!raw) { advixToast('Enter a number first.', 'err'); return; }
  const d = await api(scoped(`/contacts/${encodeURIComponent(raw)}/exists`));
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
  if (needConn()) return;
  if (!subject || !participants.length) return advixToast('Enter a group name and at least one participant.', 'err');
  const d = await apiPost(scoped('/groups'), { subject, participants });
  advixToast(d.success ? 'Group created.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Creating…'));
let currentGroupId = null;
document.getElementById('grpLookupBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  const id = document.getElementById('grpLookupId').value.trim();
  if (needConn()) return;
  if (!id) return advixToast('Paste a group ID first.', 'err');
  const d = await api(scoped(`/groups/${encodeURIComponent(id)}`));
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
  const d = await apiPut(scoped(`/groups/${encodeURIComponent(currentGroupId)}/subject`), { subject });
  advixToast(d.success ? 'Group renamed.' : (d.error || 'Failed.'), d.success ? 'ok' : 'err');
}, 'Saving…'));
document.getElementById('grpInviteBtn').addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
  if (!currentGroupId) return;
  const d = await api(scoped(`/groups/${encodeURIComponent(currentGroupId)}/invite`));
  document.getElementById('grpInviteOut').textContent = d.success ? (d.inviteLink || d.invite || JSON.stringify(d)) : (d.error || 'Failed.');
}, 'Fetching…'));
document.getElementById('grpLeaveBtn').addEventListener('click', (e) => {
  if (!currentGroupId) return;
  if (!confirm('Leave this group?')) return;
  withLoading(e.currentTarget, async () => {
    const d = await apiDelete(scoped(`/groups/${encodeURIComponent(currentGroupId)}/leave`));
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
  if (needConn()) return;
  if (!text) return advixToast('Enter status text first.', 'err');
  const d = await apiPost(scoped('/status/text'), { text, backgroundColor });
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
  const d = await api('/health');
  const c = currentConnObj();
  document.getElementById('setBaseUrl').textContent = window.location.origin;
  document.getElementById('setMax').textContent = connMeta.maxConnections;
  document.getElementById('setWebhook').textContent = c ? (c.webhookUrl ? 'Yes' : 'Not set') : '—';
  document.getElementById('setDb').textContent = d.database ? d.database.state : '—';
}

// ── util ────────────────────────────────────────────────────────────
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

// ── boot ────────────────────────────────────────────────────────────
(function boot(){
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab') || 'overview';
  // Load the connection list first so the tabs know which connection to act on.
  refreshConnections().catch(() => null).then(() => activateTab(tab));
})();
