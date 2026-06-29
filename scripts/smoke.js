'use strict';

/*
 * End-to-end smoke test. Boots nothing itself — point it at a running server:
 *   BASE=http://localhost:3000 node scripts/smoke.js
 * Exercises register -> login -> add -> send -> earn -> freeze and asserts
 * the resulting balances and idempotency behaviour. Exits non-zero on failure.
 */
const BASE = process.env.BASE || 'http://localhost:3000';
let passed = 0, failed = 0;

function ok(cond, msg) {
  if (cond) { passed++; console.log('  ✓ ' + msg); }
  else { failed++; console.log('  ✗ ' + msg); }
}

async function call(method, path, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  if (opts.idemKey) headers['Idempotency-Key'] = opts.idemKey;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  console.log('Smoke test against ' + BASE + '\n');

  // health
  const health = await call('GET', '/api/health');
  ok(health.status === 200 && health.data.db === 'up', 'health check: db up');

  // register a unique user
  const uname = 'test_' + Date.now().toString(36);
  const reg = await call('POST', '/api/auth/register', { username: uname, displayName: 'Test User', pin: '4321' });
  ok(reg.status === 201 && reg.data.token, 'register new user');
  const token = reg.data.token;

  // duplicate register should fail
  const dup = await call('POST', '/api/auth/register', { username: uname, displayName: 'X', pin: '4321' });
  ok(dup.status === 409, 'duplicate username rejected');

  // bad login
  const bad = await call('POST', '/api/auth/login', { username: uname, pin: '0000' });
  ok(bad.status === 401, 'wrong PIN rejected');

  // good login
  const login = await call('POST', '/api/auth/login', { username: uname, pin: '4321' });
  ok(login.status === 200 && login.data.token, 'login succeeds');

  // new account starts at 0
  let me = await call('GET', '/api/account/me', null, { token });
  ok(me.data.spendableCents === 0 && me.data.earnCents === 0, 'new account starts empty');

  // add $500.00
  const add = await call('POST', '/api/money/add', { amountCents: 50000 }, { token, idemKey: 'add-1' });
  ok(add.data.spendableCents === 50000, 'add $500 -> balance 50000');

  // idempotent add replay (same key) does not double
  const addReplay = await call('POST', '/api/money/add', { amountCents: 50000 }, { token, idemKey: 'add-1' });
  ok(addReplay.data.replay === true && addReplay.data.spendableCents === 50000, 'idempotent add not double-counted');

  // send $120.50
  const send = await call('POST', '/api/money/send', { recipientName: 'Maria Alvarez', amountCents: 12050 }, { token, idemKey: 'send-1' });
  ok(send.data.spendableCents === 37950, 'send $120.50 -> balance 37950');

  // overspend rejected
  const over = await call('POST', '/api/money/send', { recipientName: 'X', amountCents: 99999999 }, { token, idemKey: 'send-2' });
  ok(over.status === 400, 'overspend rejected');

  // move $200 to earn
  const earnIn = await call('POST', '/api/money/earn', { direction: 'in', amountCents: 20000 }, { token, idemKey: 'earn-1' });
  ok(earnIn.data.spendableCents === 17950 && earnIn.data.earnCents === 20000, 'move $200 to Earn');

  // withdraw $50 from earn
  const earnOut = await call('POST', '/api/money/earn', { direction: 'out', amountCents: 5000 }, { token, idemKey: 'earn-2' });
  ok(earnOut.data.spendableCents === 22950 && earnOut.data.earnCents === 15000, 'withdraw $50 from Earn');

  // freeze card
  const freeze = await call('POST', '/api/account/card/freeze', { frozen: true }, { token });
  ok(freeze.data.cardFrozen === true, 'freeze card persists');

  // transactions recorded (add, send, earn in, earn out = 4)
  const tx = await call('GET', '/api/account/transactions', null, { token });
  ok(tx.data.transactions.length === 4, 'all 4 transactions recorded');

  // unauthenticated access blocked
  const noauth = await call('GET', '/api/account/me');
  ok(noauth.status === 401, 'unauthenticated request blocked');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error('smoke test crashed:', e.message); process.exit(1); });
