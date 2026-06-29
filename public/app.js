'use strict';

/* ============================================================
   Meridian frontend — talks to the Express + Postgres backend.
   ============================================================ */

const TOKEN_KEY = 'meridian_token';
let token = localStorage.getItem(TOKEN_KEY) || null;

// client-side cache of server state
let state = {
  user: null,
  spendableCents: 0,
  earnCents: 0,
  cardFrozen: false,
  cardLast4: '4291',
  transactions: [],
  recipients: [],
};

// transient flow state
let flow = { kind: null, entry: '', recipient: null, dir: 'in', idemKey: null };

/* ---------------- API client ---------------- */
async function api(method, path, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token && opts.auth !== false) headers.Authorization = 'Bearer ' + token;
  if (opts.idemKey) headers['Idempotency-Key'] = opts.idemKey;
  const res = await fetch('/api' + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) {
    if (res.status === 401 && token) { handleSessionExpired(); }
    const err = new Error(data.error || 'Request failed');
    err.status = res.status;
    throw err;
  }
  return data;
}

function handleSessionExpired() {
  token = null;
  localStorage.removeItem(TOKEN_KEY);
  toast('Session expired — please sign in', true);
  go('login');
}

/* ---------------- router ---------------- */
const TABS = ['home', 'card', 'earn', 'activity', 'account'];
function go(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  const el = document.getElementById('s-' + id);
  if (el) { el.classList.add('active'); el.scrollTop = 0; }
  document.getElementById('nav').style.display = TABS.includes(id) ? 'flex' : 'none';
}
function nav(tab) {
  go(tab);
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'home') renderHome();
  if (tab === 'activity') renderActivity();
  if (tab === 'earn') renderEarn();
  if (tab === 'card') renderCard();
  if (tab === 'account') renderAccount();
}

/* ---------------- formatting ---------------- */
function fmtCents(c) {
  return (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function splitMoney(c) {
  const [a, b] = fmtCents(c).split('.');
  return `$${a}<span class="c">.${b}</span>`;
}
function relTime(iso) {
  const d = new Date(iso), now = Date.now();
  const s = Math.floor((now - d.getTime()) / 1000);
  if (s < 45) return 'Just now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  if (s < 172800) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
function initials(name) {
  return (name || '?').trim().charAt(0).toUpperCase();
}

/* ---------------- auth ---------------- */
async function doRegister() {
  const name = document.getElementById('reg-name').value.trim();
  const username = document.getElementById('reg-user').value.trim();
  const pin = document.getElementById('reg-pin').value.trim();
  const errEl = document.getElementById('reg-err');
  const btn = document.getElementById('reg-btn');
  errEl.textContent = '';
  btn.disabled = true; btn.textContent = 'Creating…';
  try {
    const data = await api('POST', '/auth/register', { username, displayName: name, pin }, { auth: false });
    token = data.token; localStorage.setItem(TOKEN_KEY, token);
    await loadApp();
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Create account';
  }
}

async function doLogin() {
  const username = document.getElementById('log-user').value.trim();
  const pin = document.getElementById('log-pin').value.trim();
  const errEl = document.getElementById('log-err');
  const btn = document.getElementById('log-btn');
  errEl.textContent = '';
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    const data = await api('POST', '/auth/login', { username, pin }, { auth: false });
    token = data.token; localStorage.setItem(TOKEN_KEY, token);
    await loadApp();
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Sign in';
  }
}

function logout() {
  token = null;
  localStorage.removeItem(TOKEN_KEY);
  state = { user: null, spendableCents: 0, earnCents: 0, cardFrozen: false, cardLast4: '4291', transactions: [], recipients: [] };
  go('welcome');
}

/* ---------------- data loading ---------------- */
function showLoader(text) {
  document.getElementById('loader-text').textContent = text || 'Loading…';
  document.getElementById('loader').classList.add('show');
}
function hideLoader() { document.getElementById('loader').classList.remove('show'); }

async function refreshAccount() {
  const a = await api('GET', '/account/me');
  state.user = a.user;
  state.spendableCents = a.spendableCents;
  state.earnCents = a.earnCents;
  state.cardFrozen = a.cardFrozen;
  state.cardLast4 = a.cardLast4;
}
async function refreshTransactions() {
  const t = await api('GET', '/account/transactions?limit=50');
  state.transactions = t.transactions;
}
async function refreshRecipients() {
  const r = await api('GET', '/recipients');
  state.recipients = r.recipients;
}

async function loadApp() {
  showLoader('Loading your account…');
  try {
    await Promise.all([refreshAccount(), refreshTransactions(), refreshRecipients()]);
    renderHome(); renderCard(); renderEarn();
    hideLoader();
    nav('home');
  } catch (e) {
    hideLoader();
    if (e.status === 401) { go('login'); }
    else { toast(e.message || 'Could not load account', true); go('welcome'); }
  }
}

/* ---------------- rendering ---------------- */
function txRow(t) {
  const sign = t.direction === 'in' ? '+' : '−';
  const cls = t.direction === 'in' ? 'in' : 'out';
  const jade = t.direction === 'in';
  // When a send was settled on-chain, show a verifiable BaseScan link.
  const chainLink = t.explorerUrl
    ? ` · <a href="${escapeHtml(t.explorerUrl)}" target="_blank" rel="noopener" style="color:var(--gold);text-decoration:none">⛓ on-chain ↗</a>`
    : '';
  return `<div class="tx"><span class="ic" ${jade ? 'style="color:#5FB89A;background:#16241f"' : ''}>${t.icon}</span>
    <div><div class="nm">${escapeHtml(t.counterparty)}</div><div class="sb">${escapeHtml(t.label)} · ${relTime(t.createdAt)}${chainLink}</div></div>
    <span class="amt ${cls}">${sign}$${fmtCents(t.amountCents)}</span></div>`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function renderHome() {
  document.getElementById('home-name').textContent = state.user ? state.user.displayName : '—';
  document.getElementById('home-av').textContent = state.user ? initials(state.user.displayName) : '·';
  const h = new Date().getHours();
  document.getElementById('home-greet').textContent = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  document.getElementById('home-bal').innerHTML = splitMoney(state.spendableCents);
  const list = state.transactions.slice(0, 4);
  document.getElementById('home-tx').innerHTML = list.length
    ? list.map(txRow).join('')
    : '<div class="empty">No activity yet. Add money to get started.</div>';
}
function renderActivity() {
  document.getElementById('act-tx').innerHTML = state.transactions.length
    ? state.transactions.map(txRow).join('')
    : '<div class="empty">No transactions yet.</div>';
}
function renderEarn() {
  document.getElementById('earn-bal').textContent = '$' + fmtCents(state.earnCents);
}
function renderCard() {
  const cv = document.getElementById('cardvis');
  cv.classList.toggle('frozen', state.cardFrozen);
  document.getElementById('card-last4').textContent = state.cardLast4;
  document.getElementById('card-name').textContent = state.user ? state.user.displayName.toUpperCase() : '—';
  document.getElementById('freezeLbl').textContent = state.cardFrozen ? 'Unfreeze card' : 'Freeze card';
  document.getElementById('freezeBtn').classList.toggle('active', state.cardFrozen);
}
function renderAccount() {
  if (!state.user) return;
  document.getElementById('acc-name').textContent = state.user.displayName;
  document.getElementById('acc-user').textContent = '@' + state.user.username;
  document.getElementById('acc-av').textContent = initials(state.user.displayName);
  document.getElementById('acc-spend').textContent = '$' + fmtCents(state.spendableCents);
  document.getElementById('acc-earn').textContent = '$' + fmtCents(state.earnCents);
  document.getElementById('acc-card').textContent = state.cardFrozen ? 'Frozen' : 'Active';
}

/* ---------------- card freeze ---------------- */
async function toggleFreeze() {
  const next = !state.cardFrozen;
  try {
    const r = await api('POST', '/account/card/freeze', { frozen: next });
    state.cardFrozen = r.cardFrozen;
    renderCard();
    toast(state.cardFrozen ? 'Card frozen' : 'Card unfrozen');
  } catch (e) { toast(e.message, true); }
}

/* ---------------- keypad / amount ---------------- */
function buildKeypad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'bk'];
  document.getElementById('keypad').innerHTML = keys.map((k) => {
    if (k === 'bk') return `<button class="bk" onclick="kp('bk')"><svg viewBox="0 0 24 24"><path d="M21 5H8L2 12l6 7h13a1 1 0 001-1V6a1 1 0 00-1-1zM18 9l-6 6M12 9l6 6"/></svg></button>`;
    return `<button onclick="kp('${k}')">${k}</button>`;
  }).join('');
}
function kp(k) {
  let e = flow.entry;
  if (k === 'bk') e = e.slice(0, -1);
  else if (k === '.') { if (!e.includes('.')) e = (e === '' ? '0' : e) + '.'; }
  else { if (e.includes('.') && e.split('.')[1].length >= 2) return; if (e === '0') e = k; else e += k; }
  flow.entry = e;
  updateAmountDisplay();
}
function centsFromEntry() {
  return Math.round(parseFloat(flow.entry || '0') * 100);
}
function updateAmountDisplay() {
  const e = flow.entry;
  let html;
  if (e === '') html = '<span class="c">$</span>0';
  else { const [a, b] = e.split('.'); html = '<span class="c">$</span>' + (a || '0') + (e.includes('.') ? '<span class="c">.' + (b || '') + '</span>' : ''); }
  document.getElementById('amt-display').innerHTML = html;
  const cents = centsFromEntry();
  let err = '';
  if ((flow.kind === 'send' || flow.kind === 'earnin') && cents > state.spendableCents) err = 'Exceeds your balance';
  if (flow.kind === 'earnout' && cents > state.earnCents) err = 'Exceeds your Earn balance';
  document.getElementById('amt-err').textContent = err;
  document.getElementById('amt-continue').disabled = !(cents > 0) || !!err;
}

/* ---------------- flows ---------------- */
function newIdemKey() {
  return (crypto.randomUUID ? crypto.randomUUID() : 'k-' + Date.now() + '-' + Math.random().toString(16).slice(2));
}

function startSend() {
  flow = { kind: 'send', entry: '', recipient: null, dir: 'out', idemKey: null };
  const items = state.recipients.map((r) =>
    `<div class="ritem" onclick='pickRecipient(${JSON.stringify(r).replace(/'/g, "&#39;")})'>
       <span class="ic" style="width:40px;height:40px;border-radius:12px;background:#1d2531;display:flex;align-items:center;justify-content:center;font-family:'Space Grotesk';font-weight:600;color:#f0cf9b">${initials(r.name)}</span>
       <div><div class="nm">${escapeHtml(r.name)}</div><div class="hd">${escapeHtml(r.handle)}</div></div></div>`
  ).join('');
  const addNew = `<div class="ritem" onclick="pickRecipient(null)"><span class="ic" style="width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;background:#2a2218;color:#f0cf9b;font-size:20px">+</span><div><div class="nm">New recipient</div><div class="hd">Send to a handle or address</div></div></div>`;
  document.getElementById('rlist').innerHTML = (items || '') + addNew;
  go('send-who');
}
function pickRecipient(r) {
  flow.recipient = r || { name: 'New recipient', handle: '', icon: '+' };
  openAmount('send');
}
function startAdd() { flow = { kind: 'add', entry: '', dir: 'in', idemKey: null }; openAmount('add'); }
function startEarn(dir) { flow = { kind: dir === 'in' ? 'earnin' : 'earnout', entry: '', dir, idemKey: null }; openAmount('earn'); }

function openAmount(kind) {
  flow.entry = '';
  const titleEl = document.getElementById('amt-title');
  const subEl = document.getElementById('amt-sub');
  const contEl = document.getElementById('amt-continue');
  const backEl = document.getElementById('amt-back');
  if (kind === 'send') {
    titleEl.textContent = 'Send';
    subEl.innerHTML = 'to <span style="color:var(--paper)">' + escapeHtml(flow.recipient.name) + '</span> · Balance $' + fmtCents(state.spendableCents);
    contEl.textContent = 'Continue';
    contEl.onclick = () => { prepReview(); go('review'); };
    backEl.onclick = () => go('send-who');
  } else if (kind === 'add') {
    titleEl.textContent = 'Add money';
    subEl.innerHTML = 'from Visa ••4242';
    contEl.textContent = 'Add money';
    contEl.onclick = () => {
      const cents = centsFromEntry();
      flow.idemKey = newIdemKey();
      faceID(
        () => api('POST', '/money/add', { amountCents: cents }, { idemKey: flow.idemKey }),
        'Authorizing top-up', 'home', 'Money added', '$' + fmtCents(cents) + ' is now in your balance.', '$' + fmtCents(cents)
      );
    };
    backEl.onclick = () => nav('home');
  } else if (kind === 'earn') {
    const into = flow.kind === 'earnin';
    titleEl.textContent = into ? 'Move to Earn' : 'Withdraw';
    subEl.innerHTML = into ? 'from balance · $' + fmtCents(state.spendableCents) : 'from Earn · $' + fmtCents(state.earnCents);
    contEl.textContent = into ? 'Move to Earn' : 'Withdraw';
    contEl.onclick = () => {
      const cents = centsFromEntry();
      flow.idemKey = newIdemKey();
      faceID(
        () => api('POST', '/money/earn', { direction: into ? 'in' : 'out', amountCents: cents }, { idemKey: flow.idemKey }),
        into ? 'Moving to Earn' : 'Withdrawing', 'earn',
        into ? 'Moved to Earn' : 'Withdrawn',
        into ? 'Now invested in the T-Bill Fund.' : 'Back in your spending balance.',
        '$' + fmtCents(cents)
      );
    };
    backEl.onclick = () => nav('earn');
  }
  buildKeypad(); updateAmountDisplay(); go('amount');
}

function prepReview() {
  const cents = centsFromEntry();
  document.getElementById('rev-amt').innerHTML = splitMoney(cents);
  document.getElementById('rev-to').textContent = flow.recipient.name;
  document.getElementById('rev-gets').textContent = '$' + fmtCents(cents);
  flow.idemKey = newIdemKey();
  document.getElementById('rev-confirm').onclick = () => {
    faceID(
      () => api('POST', '/money/send', {
        recipientName: flow.recipient.name,
        recipientIcon: initials(flow.recipient.name),
        amountCents: cents,
      }, { idemKey: flow.idemKey }),
      'Confirming payment', 'home', 'Sent',
      '$' + fmtCents(cents) + ' to ' + flow.recipient.name + '.', '$' + fmtCents(cents)
    );
  };
}

/* ---------------- face id (runs an async action) + success ---------------- */
let faceTimer;
async function faceID(action, label, target, sucTitle, sucMsg, sucAmt) {
  document.getElementById('faceid-label').textContent = label || 'Confirm with Face ID';
  document.getElementById('faceid-sub').textContent = 'Authenticating with your passkey…';
  const sc = document.getElementById('scanner');
  sc.classList.remove('done', 'err');
  document.getElementById('faceid').classList.add('show');
  const reduce = window.matchMedia('(prefers-reduced-motion:reduce)').matches;

  // brief scan animation, then call the API
  await sleep(reduce ? 60 : 1000);
  document.getElementById('faceid-sub').textContent = 'Processing…';
  try {
    const result = await action();
    // sync state from server response
    if (result) {
      if (typeof result.spendableCents === 'number') state.spendableCents = result.spendableCents;
      if (typeof result.earnCents === 'number') state.earnCents = result.earnCents;
    }
    // refresh transactions so the new entry shows up
    await refreshTransactions().catch(() => {});
    sc.classList.add('done');
    await sleep(reduce ? 50 : 450);
    document.getElementById('faceid').classList.remove('show');
    showSuccess(sucTitle, sucMsg, target, sucAmt);
  } catch (e) {
    sc.classList.add('err');
    document.getElementById('faceid-sub').textContent = e.message || 'Something went wrong';
    await sleep(1300);
    document.getElementById('faceid').classList.remove('show');
    toast(e.message || 'Transaction failed', true);
  }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function showSuccess(title, msg, target, amt) {
  document.getElementById('suc-title').textContent = title || 'Done';
  document.getElementById('suc-msg').textContent = msg || '';
  const a = document.getElementById('suc-amt');
  if (amt) { a.style.display = 'block'; a.textContent = amt; } else { a.style.display = 'none'; }
  document.getElementById('success').classList.add('show');
  document.getElementById('suc-btn').onclick = () => {
    document.getElementById('success').classList.remove('show');
    renderHome(); renderEarn(); renderCard(); renderAccount();
    nav(target || 'home');
  };
}

/* ---------------- misc ---------------- */
function openReceive() {
  if (state.user) document.getElementById('receive-addr').textContent = 'meridian.me/' + state.user.username + ' · 0x7Ac…' + state.cardLast4;
  document.getElementById('receive').classList.add('show');
}
function closeSheet(e) {
  if (e && e.target.closest('.sheet-card')) return;
  document.getElementById('receive').classList.remove('show');
}
let toastTimer;
function toast(msg, bad) {
  document.getElementById('toast-msg').textContent = msg;
  const t = document.getElementById('toast');
  t.classList.toggle('bad', !!bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2100);
}
function tick() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: false });
}

/* allow Enter key to submit auth forms */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const active = document.querySelector('.screen.active');
  if (!active) return;
  if (active.id === 's-login') doLogin();
  if (active.id === 's-register') doRegister();
});

/* ---------------- init ---------------- */
buildKeypad();
tick();
setInterval(tick, 10000);
if (token) {
  loadApp();
} else {
  go('welcome');
}
