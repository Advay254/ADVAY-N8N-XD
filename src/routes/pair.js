'use strict';

/**
 * GET  /pair          — Pairing UI (public, open in browser)
 * POST /pair/code     — Request pairing code (auth required)
 * GET  /pair/session  — Export SESSION_ID after linking (auth required)
 * GET  /pair/status   — Lightweight status poll used by the UI (auth required)
 */

const router  = require('express').Router();
const path    = require('path');
const fs      = require('fs-extra');

const { getSock, getConnectionStatus, connectToWhatsApp } = require('../connection');
const { authMiddleware } = require('../middleware');

const CREDS_PATH  = path.join(__dirname, '../../session/creds.json');
const SESSION_DIR = path.join(__dirname, '../../session');

// ════════════════════════════════════════════════════════════
//  GET /pair  — Serve the HTML pairing UI  (NO auth — open in browser)
// ════════════════════════════════════════════════════════════
router.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(getPairingHTML());
});

// ════════════════════════════════════════════════════════════
//  POST /pair/code  — Request pairing code from WhatsApp
//  Body JSON: { phone: "254703454155" }
// ════════════════════════════════════════════════════════════
router.post('/code', authMiddleware, async (req, res) => {
  try {
    const { status } = getConnectionStatus();

    if (status === 'connected') {
      return res.json({ success: false, error: 'Already connected. Use GET /pair/session to export your SESSION_ID.' });
    }

    const phone = String(req.body.phone || req.query.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({
        success: false,
        error: 'Valid phone required. Include country code, digits only. Example: 254703454155',
      });
    }

    let sock = getSock();

    // If no socket exists (e.g. after a dropped pairing attempt), start a fresh one
    if (!sock) {
      // Wipe any partial session files so we get a clean state
      await fs.emptyDir(SESSION_DIR);
      await connectToWhatsApp();
      // Wait for socket to initialise and receive the auth challenge from WA
      await new Promise(r => setTimeout(r, 5000));
      sock = getSock();
    }

    if (!sock) {
      return res.status(503).json({
        success: false,
        error: 'Socket not ready. Wait 5 seconds and try again.',
      });
    }

    if (sock.authState?.creds?.registered) {
      return res.status(400).json({
        success: false,
        error: 'Already registered. Use GET /pair/session to export your SESSION_ID.',
      });
    }

    const raw       = await sock.requestPairingCode(phone);
    const formatted = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '')
                        .match(/.{1,4}/g)?.join('-') || String(raw);

    return res.json({ success: true, code: formatted, phone });

  } catch (e) {
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) {
      return res.status(429).json({ success: false, error: 'Rate limited by WhatsApp. Wait 60 seconds and try again.' });
    }
    if (msg.includes('Bad Request') || msg.includes('400')) {
      return res.status(400).json({ success: false, error: 'WhatsApp rejected this number. Make sure it is registered on WhatsApp.' });
    }
    return res.status(500).json({ success: false, error: msg });
  }
});

// ════════════════════════════════════════════════════════════
//  GET /pair/session  — Export SESSION_ID after "Device linked"
// ════════════════════════════════════════════════════════════
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();

    if (status !== 'connected') {
      return res.status(503).json({
        success: false,
        error: `Not connected yet — status is "${status}". Complete pairing in WhatsApp first.`,
        status,
      });
    }

    if (!fs.existsSync(CREDS_PATH)) {
      return res.status(500).json({ success: false, error: 'creds.json missing despite connected status.' });
    }

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    JSON.parse(credsJson); // validate JSON

    const sessionId = `advix~${Buffer.from(credsJson, 'utf8').toString('base64')}`;
    return res.json({ success: true, sessionId, user });

  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ════════════════════════════════════════════════════════════
//  GET /pair/status  — Polled by the UI every 3 seconds
// ════════════════════════════════════════════════════════════
router.get('/status', authMiddleware, (req, res) => {
  const { status, user } = getConnectionStatus();
  res.json({ success: true, status, user: user || null });
});

// ════════════════════════════════════════════════════════════
//  HTML PAGE
// ════════════════════════════════════════════════════════════
function getPairingHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>ADVIX-MD — Pair Device</title>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#0d0d0d;--surface:#161616;--border:#2a2a2a;
  --accent:#00e5a0;--accent2:#00b4d8;--text:#e8e8e8;--muted:#888;
  --error:#ff4d6d;--success:#00e5a0;--radius:14px;
}
body{background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
  min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);
  padding:40px 36px;width:100%;max-width:460px;box-shadow:0 24px 64px rgba(0,0,0,.5);}
.logo{display:flex;align-items:center;gap:12px;margin-bottom:28px;}
.logo-icon{width:44px;height:44px;background:linear-gradient(135deg,var(--accent),var(--accent2));
  border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:22px;}
.logo h1{font-size:20px;font-weight:700;letter-spacing:-.3px;}
.logo p{font-size:12px;color:var(--muted);margin-top:2px;}
.status-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;background:var(--bg);
  border-radius:8px;border:1px solid var(--border);font-size:12px;color:var(--muted);margin-bottom:28px;}
.dot{width:8px;height:8px;border-radius:50%;background:var(--border);flex-shrink:0;transition:background .3s;}
.dot.connected{background:var(--success);box-shadow:0 0 6px var(--success);}
.dot.connecting,.dot.qr{background:var(--accent2);animation:pulse 1.2s infinite;}
.dot.disconnected{background:var(--error);}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
.step{display:none;flex-direction:column;gap:16px;animation:fi .25s ease;}
.step.active{display:flex;}
@keyframes fi{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
.step-hdr{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:11px;
  font-weight:600;text-transform:uppercase;letter-spacing:.8px;}
.step-num{width:22px;height:22px;border-radius:50%;background:var(--border);border:2px solid var(--accent);
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;
  color:var(--accent);flex-shrink:0;}
h2{font-size:22px;font-weight:700;letter-spacing:-.3px;}
p.sub{font-size:14px;color:var(--muted);line-height:1.5;}
.input-group{display:flex;flex-direction:column;gap:6px;}
label{font-size:13px;color:var(--muted);font-weight:500;}
.phone-wrap{display:flex;align-items:center;background:var(--bg);border:1.5px solid var(--border);
  border-radius:10px;overflow:hidden;transition:border-color .2s;}
.phone-wrap:focus-within{border-color:var(--accent);}
.phone-ico{padding:0 14px;font-size:18px;color:var(--muted);border-right:1.5px solid var(--border);
  height:52px;display:flex;align-items:center;background:var(--surface);flex-shrink:0;}
input[type=tel]{background:transparent;border:none;outline:none;color:var(--text);
  font-size:16px;padding:0 16px;height:52px;width:100%;letter-spacing:.5px;}
input::placeholder{color:var(--border);}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;height:52px;border:none;
  border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;transition:opacity .15s,transform .1s;width:100%;}
.btn:active{transform:scale(.98);}
.btn:disabled{opacity:.4;cursor:not-allowed;transform:none;}
.btn-primary{background:linear-gradient(135deg,var(--accent),var(--accent2));color:#000;}
.btn-ghost{background:var(--border);color:var(--text);}
.code-box{background:var(--bg);border:1.5px solid var(--border);border-radius:10px;padding:24px;text-align:center;}
.code-lbl{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:12px;}
.code-val{font-size:40px;font-weight:800;letter-spacing:8px;color:var(--accent);font-family:'Courier New',monospace;}
.code-timer{margin-top:10px;font-size:12px;color:var(--muted);}
.code-timer span{color:var(--accent);font-weight:700;}
.ilist{display:flex;flex-direction:column;gap:10px;padding:16px;background:var(--bg);
  border-radius:10px;border:1px solid var(--border);}
.ilist li{display:flex;align-items:flex-start;gap:10px;font-size:13px;color:var(--muted);line-height:1.5;list-style:none;}
.ilist .n{background:var(--border);color:var(--accent);border-radius:50%;width:20px;height:20px;
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;margin-top:1px;}
.session-box{background:var(--bg);border:1.5px solid var(--accent);border-radius:10px;
  padding:14px;display:flex;align-items:flex-start;gap:10px;}
.sid{font-size:11px;font-family:monospace;color:var(--accent);word-break:break-all;flex:1;line-height:1.6;
  max-height:90px;overflow-y:auto;}
.copy-btn{background:var(--accent);color:#000;border:none;border-radius:8px;padding:8px 14px;
  font-size:12px;font-weight:700;cursor:pointer;flex-shrink:0;transition:opacity .15s;white-space:nowrap;}
.copy-btn:hover{opacity:.85;}
.alert{padding:12px 16px;border-radius:10px;font-size:13px;line-height:1.5;display:none;}
.alert.show{display:block;}
.err{background:rgba(255,77,109,.12);border:1px solid rgba(255,77,109,.3);color:var(--error);}
.ok{background:rgba(0,229,160,.1);border:1px solid rgba(0,229,160,.3);color:var(--success);}
.info{background:rgba(0,180,216,.1);border:1px solid rgba(0,180,216,.3);color:var(--accent2);}
.spin{width:18px;height:18px;border:2.5px solid rgba(0,0,0,.2);border-top-color:#000;
  border-radius:50%;animation:sp .7s linear infinite;display:none;}
.spin.show{display:block;}
@keyframes sp{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="card">

  <!-- Logo -->
  <div class="logo">
    <div class="logo-icon">⚡</div>
    <div><h1>ADVIX-MD</h1><p>WhatsApp ↔ n8n Gateway</p></div>
  </div>

  <!-- Live status -->
  <div class="status-bar">
    <div class="dot" id="dot"></div>
    <span id="statusTxt">Checking…</span>
  </div>

  <!-- STEP 1 — Enter number -->
  <div class="step active" id="s1">
    <div class="step-hdr"><div class="step-num">1</div>Enter your number</div>
    <h2>Link your WhatsApp</h2>
    <p class="sub">Enter your number with country code. A pairing code will be generated instantly.</p>

    <div class="input-group">
      <label for="ph">Phone number</label>
      <div class="phone-wrap">
        <span class="phone-ico">📱</span>
        <input type="tel" id="ph" placeholder="254703454155" inputmode="numeric"/>
      </div>
    </div>

    <div class="alert err" id="e1"></div>

    <button class="btn btn-primary" id="genBtn" onclick="getCode()">
      <div class="spin" id="sp"></div>
      <span id="genLbl">Generate pairing code</span>
    </button>
  </div>

  <!-- STEP 2 — Enter code in WA -->
  <div class="step" id="s2">
    <div class="step-hdr"><div class="step-num">2</div>Enter code in WhatsApp</div>
    <h2>Your pairing code</h2>

    <div class="code-box">
      <div class="code-lbl">Enter this code in WhatsApp — valid for 160 seconds</div>
      <div class="code-val" id="codeVal">----</div>
      <div class="code-timer">Expires in <span id="timer">160</span>s</div>
    </div>

    <ul class="ilist">
      <li><span class="n">1</span>Open WhatsApp on your phone</li>
      <li><span class="n">2</span>Go to <strong>Settings → Linked Devices → Link a Device</strong></li>
      <li><span class="n">3</span>Tap <strong>"Link with phone number instead"</strong></li>
      <li><span class="n">4</span>Enter the code shown above</li>
      <li><span class="n">5</span>Wait for <strong>"Device linked"</strong></li>
    </ul>

    <div class="alert info show" id="waiting">⏳ Waiting for WhatsApp to confirm…</div>
    <div class="alert err" id="e2"></div>

    <button class="btn btn-ghost" onclick="back()" style="margin-top:4px;">← Try a different number</button>
  </div>

  <!-- STEP 3 — Copy SESSION_ID -->
  <div class="step" id="s3">
    <div class="step-hdr"><div class="step-num">3</div>Connected!</div>
    <h2>Copy your SESSION_ID</h2>
    <p class="sub">Set this as the <code style="color:var(--accent);font-size:12px;">SESSION_ID</code> env var on Render, then redeploy.</p>

    <div class="session-box">
      <div class="sid" id="sid"></div>
      <button class="copy-btn" id="cpyBtn" onclick="copySID()">Copy</button>
    </div>

    <ul class="ilist">
      <li><span class="n">1</span>Copy the SESSION_ID above</li>
      <li><span class="n">2</span>Render dashboard → <strong>Environment</strong></li>
      <li><span class="n">3</span>Set <strong>SESSION_ID</strong> = paste value → Save</li>
      <li><span class="n">4</span>Render redeploys → bot stays connected forever</li>
    </ul>

    <div class="alert ok show">✅ Pairing complete. Your bot is live!</div>
  </div>

</div>

<script>
// ── API key: read from localStorage or ask once ───────────────────────
let API_KEY = localStorage.getItem('advix_api_key') || '';
if (!API_KEY) {
  API_KEY = (prompt('Enter your API_KEY (from Render env vars):') || '').trim();
  if (API_KEY) localStorage.setItem('advix_api_key', API_KEY);
}

let timerInt = null;
let secs = 160;

// ── Status poller ─────────────────────────────────────────────────────
async function poll() {
  try {
    const r    = await fetch('/pair/status', { headers: { 'X-API-Key': API_KEY } });
    const data = await r.json();
    const dot  = document.getElementById('dot');
    const txt  = document.getElementById('statusTxt');
    dot.className = 'dot ' + (data.status || 'disconnected');
    if (data.status === 'connected') {
      txt.textContent = 'Connected — ' + (data.user?.name || '') + ' (' + (data.user?.phone || '') + ')';
      if (document.getElementById('s2').classList.contains('active')) await loadSID();
    } else if (data.status === 'connecting') {
      txt.textContent = 'Connecting to WhatsApp…';
    } else if (data.status === 'qr') {
      txt.textContent = 'Ready — enter code in WhatsApp';
    } else {
      txt.textContent = 'Disconnected';
    }
  } catch { document.getElementById('statusTxt').textContent = 'Cannot reach server'; }
}
poll();
setInterval(poll, 3000);

// ── Step 1 — Request code ─────────────────────────────────────────────
async function getCode() {
  const phone = document.getElementById('ph').value.replace(/\D/g,'');
  const e1    = document.getElementById('e1');
  e1.classList.remove('show');

  if (!phone || phone.length < 7) {
    e1.textContent = 'Enter your full number with country code (e.g. 254703454155).';
    e1.classList.add('show'); return;
  }

  const btn = document.getElementById('genBtn');
  const sp  = document.getElementById('sp');
  const lbl = document.getElementById('genLbl');
  btn.disabled = true; sp.classList.add('show'); lbl.textContent = 'Requesting…';

  try {
    const r    = await fetch('/pair/code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY },
      body: JSON.stringify({ phone }),
    });
    const data = await r.json();

    if (!data.success) {
      e1.textContent = data.error || 'Failed to get code.';
      e1.classList.add('show'); return;
    }

    document.getElementById('codeVal').textContent = data.code;
    show('s2'); startTimer();

  } catch {
    e1.textContent = 'Network error — is the server running?';
    e1.classList.add('show');
  } finally {
    btn.disabled = false; sp.classList.remove('show'); lbl.textContent = 'Generate pairing code';
  }
}

// ── Timer ─────────────────────────────────────────────────────────────
function startTimer() {
  secs = 160;
  document.getElementById('timer').textContent = secs;
  if (timerInt) clearInterval(timerInt);
  timerInt = setInterval(() => {
    secs--;
    document.getElementById('timer').textContent = secs;
    if (secs <= 0) {
      clearInterval(timerInt);
      const e2 = document.getElementById('e2');
      e2.textContent = 'Code expired. Go back and generate a new one.';
      e2.classList.add('show');
      document.getElementById('waiting').style.display = 'none';
    }
  }, 1000);
}

// ── Step 3 — Load SESSION_ID ──────────────────────────────────────────
async function loadSID() {
  try {
    const r    = await fetch('/pair/session', { headers: { 'X-API-Key': API_KEY } });
    const data = await r.json();
    if (!data.success) return;
    clearInterval(timerInt);
    document.getElementById('sid').textContent = data.sessionId;
    show('s3');
  } catch { /* retry on next poll */ }
}

// ── Copy SESSION_ID ───────────────────────────────────────────────────
async function copySID() {
  const text = document.getElementById('sid').textContent;
  const btn  = document.getElementById('cpyBtn');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'),
      { value: text, style: 'position:fixed;opacity:0' });
    document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
  }
  btn.textContent = 'Copied ✓';
  setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
}

// ── Navigation ────────────────────────────────────────────────────────
function show(id) {
  document.querySelectorAll('.step').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}
function back() {
  if (timerInt) clearInterval(timerInt);
  document.getElementById('e2').classList.remove('show');
  show('s1');
}

document.getElementById('ph').addEventListener('keydown', e => { if (e.key === 'Enter') getCode(); });

// If already connected when page loads, skip to step 3
(async () => {
  try {
    const r    = await fetch('/pair/status', { headers: { 'X-API-Key': API_KEY } });
    const data = await r.json();
    if (data.status === 'connected') await loadSID();
  } catch {}
})();
</script>
</body>
</html>`;
}

module.exports = router;
