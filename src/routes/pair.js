'use strict';

const router  = require('express').Router();
const path    = require('path');
const fs      = require('fs-extra');
const QRCode  = require('qrcode');

const { getSock, getConnectionStatus, connectToWhatsApp } = require('../connection');
const { authMiddleware } = require('../middleware');

const CREDS_PATH  = path.join(__dirname, '../../session/creds.json');
const SESSION_DIR = path.join(__dirname, '../../session');

// ── GET /pair  (public — open in browser) ────────────────────────────
router.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(getHTML());
});

// ── POST /pair/code  — request pairing code ──────────────────────────
router.post('/code', authMiddleware, async (req, res) => {
  try {
    const { status } = getConnectionStatus();
    if (status === 'connected') {
      return res.json({ success: false, error: 'Already connected. Use GET /pair/session.' });
    }

    const phone = String(req.body.phone || '').replace(/\D/g, '');
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: 'Valid phone with country code required. Example: 254703454155' });
    }

    let sock = getSock();
    if (!sock) {
      await fs.emptyDir(SESSION_DIR);
      await connectToWhatsApp();
      await new Promise(r => setTimeout(r, 5000));
      sock = getSock();
    }

    if (!sock) return res.status(503).json({ success: false, error: 'Socket not ready. Wait 5 seconds and retry.' });
    if (sock.authState?.creds?.registered) return res.status(400).json({ success: false, error: 'Already registered. Use GET /pair/session.' });

    const raw  = await sock.requestPairingCode(phone);
    const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g)?.join('-') || String(raw);

    return res.json({ success: true, code, phone });
  } catch (e) {
    const msg = e.message || String(e);
    if (msg.includes('rate') || msg.includes('429')) return res.status(429).json({ success: false, error: 'Rate limited. Wait 60 seconds.' });
    return res.status(500).json({ success: false, error: msg });
  }
});

// ── GET /pair/qr  — returns current QR as base64 data URL ────────────
router.get('/qr', authMiddleware, async (req, res) => {
  try {
    const { status, qr } = getConnectionStatus();

    if (status === 'connected') return res.json({ success: false, error: 'Already connected.' });

    let sock = getSock();
    if (!sock) {
      await fs.emptyDir(SESSION_DIR);
      await connectToWhatsApp();
      // Wait up to 10s for the QR to be generated
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 500));
        const s = getConnectionStatus();
        if (s.qr || s.status === 'connected') break;
      }
    }

    const { qr: currentQr, status: currentStatus } = getConnectionStatus();

    if (currentStatus === 'connected') return res.json({ success: false, error: 'Already connected.' });
    if (!currentQr) return res.status(503).json({ success: false, error: 'QR not ready yet. Wait 3 seconds and retry.' });

    const dataUrl = await QRCode.toDataURL(currentQr, { width: 300, margin: 2 });
    return res.json({ success: true, qr: dataUrl });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ── GET /pair/session  — export SESSION_ID ───────────────────────────
router.get('/session', authMiddleware, async (req, res) => {
  try {
    const { status, user } = getConnectionStatus();
    if (status !== 'connected') return res.status(503).json({ success: false, error: `Not connected yet — status is "${status}". Complete pairing first.`, status });
    if (!fs.existsSync(CREDS_PATH)) return res.status(500).json({ success: false, error: 'creds.json missing.' });

    const credsJson = await fs.readFile(CREDS_PATH, 'utf8');
    JSON.parse(credsJson);
    return res.json({ success: true, sessionId: `advix~${Buffer.from(credsJson, 'utf8').toString('base64')}`, user });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ── GET /pair/status  — polled by UI ─────────────────────────────────
router.get('/status', authMiddleware, (req, res) => {
  const { status, user } = getConnectionStatus();
  res.json({ success: true, status, user: user || null });
});

// ── HTML ─────────────────────────────────────────────────────────────
function getHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>ADVIX-MD — Pair Device</title>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0d0d0d;--sf:#161616;--bd:#2a2a2a;--ac:#00e5a0;--ac2:#00b4d8;--tx:#e8e8e8;--mu:#888;--er:#ff4d6d}
body{background:var(--bg);color:var(--tx);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
  min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{background:var(--sf);border:1px solid var(--bd);border-radius:14px;padding:40px 36px;
  width:100%;max-width:460px;box-shadow:0 24px 64px rgba(0,0,0,.5)}
.logo{display:flex;align-items:center;gap:12px;margin-bottom:28px}
.logo-ic{width:44px;height:44px;background:linear-gradient(135deg,var(--ac),var(--ac2));
  border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:22px}
.logo h1{font-size:20px;font-weight:700}
.logo p{font-size:12px;color:var(--mu);margin-top:2px}
.sbar{display:flex;align-items:center;gap:8px;padding:10px 14px;background:var(--bg);
  border-radius:8px;border:1px solid var(--bd);font-size:12px;color:var(--mu);margin-bottom:28px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--bd);flex-shrink:0;transition:background .3s}
.dot.connected{background:var(--ac);box-shadow:0 0 6px var(--ac)}
.dot.connecting,.dot.qr{background:var(--ac2);animation:pulse 1.2s infinite}
.dot.disconnected{background:var(--er)}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
/* Mode tabs */
.tabs{display:flex;gap:4px;background:var(--bg);border-radius:10px;padding:4px;margin-bottom:20px;border:1px solid var(--bd)}
.tab{flex:1;padding:10px;border:none;border-radius:8px;cursor:pointer;font-size:13px;
  font-weight:600;background:transparent;color:var(--mu);transition:all .2s}
.tab.active{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(0,0,0,.4)}
/* Steps */
.step{display:none;flex-direction:column;gap:16px;animation:fi .25s ease}
.step.active{display:flex}
@keyframes fi{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
.shdr{display:flex;align-items:center;gap:10px;color:var(--mu);font-size:11px;font-weight:600;
  text-transform:uppercase;letter-spacing:.8px}
.snum{width:22px;height:22px;border-radius:50%;background:var(--bd);border:2px solid var(--ac);
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:var(--ac);flex-shrink:0}
h2{font-size:22px;font-weight:700}
p.sub{font-size:14px;color:var(--mu);line-height:1.5}
.ig{display:flex;flex-direction:column;gap:6px}
label{font-size:13px;color:var(--mu);font-weight:500}
.pw{display:flex;align-items:center;background:var(--bg);border:1.5px solid var(--bd);
  border-radius:10px;overflow:hidden;transition:border-color .2s}
.pw:focus-within{border-color:var(--ac)}
.pic{padding:0 14px;font-size:18px;color:var(--mu);border-right:1.5px solid var(--bd);
  height:52px;display:flex;align-items:center;background:var(--sf);flex-shrink:0}
input[type=tel]{background:transparent;border:none;outline:none;color:var(--tx);
  font-size:16px;padding:0 16px;height:52px;width:100%;letter-spacing:.5px}
input::placeholder{color:var(--bd)}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;height:52px;border:none;
  border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;transition:opacity .15s,transform .1s;width:100%}
.btn:active{transform:scale(.98)}.btn:disabled{opacity:.4;cursor:not-allowed;transform:none}
.bp{background:linear-gradient(135deg,var(--ac),var(--ac2));color:#000}
.bg{background:var(--bd);color:var(--tx)}
/* Code display */
.cbox{background:var(--bg);border:1.5px solid var(--bd);border-radius:10px;padding:24px;text-align:center}
.clbl{font-size:11px;color:var(--mu);text-transform:uppercase;letter-spacing:1px;margin-bottom:12px}
.cval{font-size:40px;font-weight:800;letter-spacing:8px;color:var(--ac);font-family:'Courier New',monospace}
.ctmr{margin-top:10px;font-size:12px;color:var(--mu)}
.ctmr span{color:var(--ac);font-weight:700}
/* QR */
.qrbox{background:var(--bg);border:1.5px solid var(--bd);border-radius:10px;padding:20px;
  display:flex;flex-direction:column;align-items:center;gap:12px;min-height:200px;
  justify-content:center;text-align:center}
.qrbox img{border-radius:8px;max-width:220px;border:8px solid #fff}
.qrbox .qr-hint{font-size:12px;color:var(--mu);line-height:1.5}
.qr-refresh{background:transparent;border:1px solid var(--bd);color:var(--mu);
  border-radius:8px;padding:8px 16px;cursor:pointer;font-size:12px;transition:all .2s}
.qr-refresh:hover{border-color:var(--ac);color:var(--ac)}
/* Instructions */
.il{display:flex;flex-direction:column;gap:10px;padding:16px;background:var(--bg);
  border-radius:10px;border:1px solid var(--bd)}
.il li{display:flex;align-items:flex-start;gap:10px;font-size:13px;color:var(--mu);
  line-height:1.5;list-style:none}
.il .n{background:var(--bd);color:var(--ac);border-radius:50%;width:20px;height:20px;
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;margin-top:1px}
/* Session ID */
.sbox{background:var(--bg);border:1.5px solid var(--ac);border-radius:10px;padding:14px;
  display:flex;align-items:flex-start;gap:10px}
.sid{font-size:11px;font-family:monospace;color:var(--ac);word-break:break-all;flex:1;
  line-height:1.6;max-height:90px;overflow-y:auto}
.cpb{background:var(--ac);color:#000;border:none;border-radius:8px;padding:8px 14px;
  font-size:12px;font-weight:700;cursor:pointer;flex-shrink:0;transition:opacity .15s;white-space:nowrap}
.cpb:hover{opacity:.85}
/* Alerts */
.al{padding:12px 16px;border-radius:10px;font-size:13px;line-height:1.5;display:none}
.al.show{display:block}
.er-al{background:rgba(255,77,109,.12);border:1px solid rgba(255,77,109,.3);color:var(--er)}
.ok-al{background:rgba(0,229,160,.1);border:1px solid rgba(0,229,160,.3);color:var(--ac)}
.in-al{background:rgba(0,180,216,.1);border:1px solid rgba(0,180,216,.3);color:var(--ac2)}
/* Spinner */
.sp{width:18px;height:18px;border:2.5px solid rgba(0,0,0,.2);border-top-color:#000;
  border-radius:50%;animation:spin .7s linear infinite;display:none}
.sp.show{display:block}
@keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="card">
  <div class="logo">
    <div class="logo-ic">⚡</div>
    <div><h1>ADVIX-MD</h1><p>WhatsApp ↔ n8n Gateway</p></div>
  </div>

  <div class="sbar">
    <div class="dot" id="dot"></div>
    <span id="stxt">Checking…</span>
  </div>

  <!-- Mode selector -->
  <div class="tabs" id="modeTabs">
    <button class="tab active" onclick="setMode('code')">🔢 Phone number</button>
    <button class="tab" onclick="setMode('qr')">📷 QR code</button>
  </div>

  <!-- ── STEP 1 (shared) ── -->
  <div class="step active" id="s1">
    <!-- Phone number mode -->
    <div id="phoneMode">
      <div class="shdr"><div class="snum">1</div>Enter your number</div>
      <h2>Link your WhatsApp</h2>
      <p class="sub">Enter your WhatsApp number with country code. A pairing code will appear instantly.</p>
      <div class="ig">
        <label for="ph">Phone number</label>
        <div class="pw"><span class="pic">📱</span>
          <input type="tel" id="ph" placeholder="254703454155" inputmode="numeric"/>
        </div>
      </div>
      <div class="al er-al" id="e1"></div>
      <button class="btn bp" id="genBtn" onclick="getCode()">
        <div class="sp" id="sp1"></div>
        <span id="genLbl">Generate pairing code</span>
      </button>
    </div>

    <!-- QR mode -->
    <div id="qrMode" style="display:none">
      <div class="shdr"><div class="snum">1</div>Scan QR code</div>
      <h2>Link with QR</h2>
      <p class="sub">Scan this code with WhatsApp. Works for all account types including WhatsApp Business.</p>
      <div class="qrbox" id="qrbox">
        <div class="sp show" id="qrSp" style="width:32px;height:32px;border-width:3px;border-top-color:var(--ac)"></div>
        <p class="qr-hint">Loading QR code…</p>
      </div>
      <div class="al er-al" id="eqr"></div>
      <button class="qr-refresh" onclick="loadQR()">↻ Refresh QR</button>
    </div>
  </div>

  <!-- ── STEP 2 (code mode only) ── -->
  <div class="step" id="s2">
    <div class="shdr"><div class="snum">2</div>Enter code in WhatsApp</div>
    <h2>Your pairing code</h2>
    <div class="cbox">
      <div class="clbl">Enter this in WhatsApp — valid for 160 seconds</div>
      <div class="cval" id="cval">----</div>
      <div class="ctmr">Expires in <span id="tmr">160</span>s</div>
    </div>
    <ul class="il">
      <li><span class="n">1</span>Open WhatsApp on your phone</li>
      <li><span class="n">2</span>Settings → Linked Devices → Link a Device</li>
      <li><span class="n">3</span>Tap <strong>"Link with phone number instead"</strong></li>
      <li><span class="n">4</span>Enter the code shown above</li>
      <li><span class="n">5</span>Wait for <strong>"Device linked"</strong></li>
    </ul>
    <div class="al in-al show" id="wait">⏳ Waiting for WhatsApp to confirm…</div>
    <div class="al er-al" id="e2"></div>
    <button class="btn bg" onclick="back()" style="margin-top:4px">← Try again</button>
  </div>

  <!-- ── STEP 3 (success) ── -->
  <div class="step" id="s3">
    <div class="shdr"><div class="snum">3</div>Connected!</div>
    <h2>Copy your SESSION_ID</h2>
    <p class="sub">Set this as <code style="color:var(--ac);font-size:12px">SESSION_ID</code> in Render env vars, then redeploy.</p>
    <div class="sbox">
      <div class="sid" id="sid"></div>
      <button class="cpb" id="cpb" onclick="copy()">Copy</button>
    </div>
    <ul class="il">
      <li><span class="n">1</span>Copy the SESSION_ID above</li>
      <li><span class="n">2</span>Render → Environment → set <strong>SESSION_ID</strong> = paste value</li>
      <li><span class="n">3</span>Save → Redeploy → bot stays connected forever ✅</li>
    </ul>
    <div class="al ok-al show">✅ Pairing complete. Your bot is live!</div>
  </div>
</div>

<script>
const KEY = localStorage.getItem('advix_key') || (() => {
  const k = (prompt('Enter your API_KEY:') || '').trim();
  if (k) localStorage.setItem('advix_key', k);
  return k;
})();

let mode = 'code', tmrInt = null, qrInt = null, secs = 160;

// ── Status poll ───────────────────────────────────────────────────────
async function poll() {
  try {
    const r = await fetch('/pair/status', { headers: { 'X-API-Key': KEY } });
    const d = await r.json();
    const dot = document.getElementById('dot');
    const txt = document.getElementById('stxt');
    dot.className = 'dot ' + (d.status || 'disconnected');
    if (d.status === 'connected') {
      txt.textContent = 'Connected — ' + (d.user?.name || '') + ' (' + (d.user?.phone || '') + ')';
      const s2 = document.getElementById('s2');
      const s1 = document.getElementById('s1');
      const inS2 = s2.classList.contains('active');
      const inQR = mode === 'qr' && s1.classList.contains('active');
      if (inS2 || inQR) await loadSID();
    } else if (d.status === 'connecting') txt.textContent = 'Connecting…';
    else if (d.status === 'qr') txt.textContent = 'Ready — scan QR or enter code';
    else txt.textContent = 'Disconnected';
  } catch { document.getElementById('stxt').textContent = 'Cannot reach server'; }
}
poll(); setInterval(poll, 3000);

// ── Mode switch ───────────────────────────────────────────────────────
function setMode(m) {
  mode = m;
  document.querySelectorAll('.tab').forEach((t,i) => t.classList.toggle('active', (m==='code'&&i===0)||(m==='qr'&&i===1)));
  document.getElementById('phoneMode').style.display = m === 'code' ? '' : 'none';
  document.getElementById('qrMode').style.display    = m === 'qr'   ? '' : 'none';
  if (m === 'qr') loadQR();
}

// ── QR ────────────────────────────────────────────────────────────────
async function loadQR() {
  const box = document.getElementById('qrbox');
  const eqr = document.getElementById('eqr');
  eqr.classList.remove('show');
  box.innerHTML = '<div class="sp show" style="width:32px;height:32px;border-width:3px;border-top-color:var(--ac)"></div><p class="qr-hint">Loading…</p>';
  try {
    const r = await fetch('/pair/qr', { headers: { 'X-API-Key': KEY } });
    const d = await r.json();
    if (!d.success) {
      box.innerHTML = '<p class="qr-hint" style="color:var(--mu)">' + (d.error || 'QR not ready') + '</p>';
      return;
    }
    box.innerHTML = '<img src="' + d.qr + '" alt="QR Code"/>' +
      '<p class="qr-hint">Open WhatsApp → Settings → Linked Devices<br>→ Link a Device → scan this code</p>';
    // Auto-refresh QR every 20s (WA refreshes it on the same interval)
    if (qrInt) clearInterval(qrInt);
    qrInt = setInterval(loadQR, 20000);
  } catch (e) {
    box.innerHTML = '<p class="qr-hint" style="color:var(--er)">Failed to load QR: ' + e.message + '</p>';
  }
}

// ── Phone pairing ─────────────────────────────────────────────────────
async function getCode() {
  const phone = document.getElementById('ph').value.replace(/\D/g,'');
  const e1    = document.getElementById('e1');
  e1.classList.remove('show');
  if (!phone || phone.length < 7) {
    e1.textContent = 'Enter your full number with country code (e.g. 254703454155).';
    return e1.classList.add('show');
  }
  const btn = document.getElementById('genBtn');
  const sp  = document.getElementById('sp1');
  const lbl = document.getElementById('genLbl');
  btn.disabled=true; sp.classList.add('show'); lbl.textContent='Requesting…';
  try {
    const r = await fetch('/pair/code', {
      method:'POST', headers:{'Content-Type':'application/json','X-API-Key':KEY},
      body: JSON.stringify({ phone }),
    });
    const d = await r.json();
    if (!d.success) { e1.textContent = d.error||'Failed.'; return e1.classList.add('show'); }
    document.getElementById('cval').textContent = d.code;
    show('s2'); startTimer();
  } catch { e1.textContent='Network error.'; e1.classList.add('show'); }
  finally { btn.disabled=false; sp.classList.remove('show'); lbl.textContent='Generate pairing code'; }
}

function startTimer() {
  secs=160; document.getElementById('tmr').textContent=secs;
  if(tmrInt) clearInterval(tmrInt);
  tmrInt=setInterval(()=>{
    secs--;
    document.getElementById('tmr').textContent=secs;
    if(secs<=0){
      clearInterval(tmrInt);
      const e2=document.getElementById('e2');
      e2.textContent='Code expired. Click "← Try again" to get a new one.';
      e2.classList.add('show');
      document.getElementById('wait').style.display='none';
    }
  },1000);
}

// ── Load SESSION_ID ───────────────────────────────────────────────────
async function loadSID() {
  try {
    const r = await fetch('/pair/session',{headers:{'X-API-Key':KEY}});
    const d = await r.json();
    if(!d.success) return;
    clearInterval(tmrInt); clearInterval(qrInt);
    document.getElementById('sid').textContent = d.sessionId;
    show('s3');
  } catch {}
}

async function copy() {
  const text = document.getElementById('sid').textContent;
  const btn  = document.getElementById('cpb');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta=Object.assign(document.createElement('textarea'),{value:text,style:'position:fixed;opacity:0'});
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
  }
  btn.textContent='Copied ✓'; setTimeout(()=>btn.textContent='Copy',2000);
}

function show(id){ document.querySelectorAll('.step').forEach(s=>s.classList.remove('active')); document.getElementById(id).classList.add('active'); }
function back(){ clearInterval(tmrInt); document.getElementById('e2').classList.remove('show'); show('s1'); }

document.getElementById('ph').addEventListener('keydown',e=>{if(e.key==='Enter')getCode();});

// Auto-advance if already connected on load
(async()=>{
  try{
    const r=await fetch('/pair/status',{headers:{'X-API-Key':KEY}});
    const d=await r.json();
    if(d.status==='connected') await loadSID();
  }catch{}
})();
</script>
</body>
</html>`;
}

module.exports = router;
