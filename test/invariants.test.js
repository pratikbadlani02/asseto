'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const inv = require('../src/invariants');

const UID = '11111111-1111-1111-1111-111111111111';
const cust = (b) => `cust:${UID}:${b}`;

test('L4.1 balanced entry passes, off-by-50 fails', () => {
  const ok = inv.checkEntryBalances([
    { entryId: 'e1', asset: 'USD', amount: -12050n },
    { entryId: 'e1', asset: 'USD', amount: 12050n },
  ]);
  assert.equal(ok.ok, true);

  const bad = inv.checkEntryBalances([
    { entryId: 'e2', asset: 'USD', amount: -12050n },
    { entryId: 'e2', asset: 'USD', amount: 12000n },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.violations[0].delta, '-50');
});

test('L4.2 reserves: exact cover ok, shortfall under-reserved, surplus over-reserved', () => {
  const okR = inv.checkReserves({ USDC: 1_000_000n }, { USDC: 1_000_000n });
  assert.equal(okR.ok, true);

  const short = inv.checkReserves({ USDC: 1_000_000n }, { USDC: 999_000n });
  assert.equal(short.ok, false);
  assert.equal(short.violations[0].scope, 'UNDER-RESERVED');

  const surplus = inv.checkReserves({ USDC: 1_000_000n }, { USDC: 1_050_000n });
  assert.equal(surplus.ok, false);
  assert.equal(surplus.violations[0].scope, 'OVER-RESERVED');
});

test('L4.2 reserves: within bps tolerance passes', () => {
  // 10 bps of 1,000,000 = 1000 tolerance; a 500 surplus is inside the band.
  const r = inv.checkReserves({ USDC: 1_000_000n }, { USDC: 1_000_500n }, {}, { toleranceBps: 10 });
  assert.equal(r.ok, true);
});

test('L4.3 FBO: equal ok, 100-cent mismatch fails', () => {
  assert.equal(inv.checkFboReconciliation(482050n, 482050n).ok, true);
  const bad = inv.checkFboReconciliation(482050n, 482150n);
  assert.equal(bad.ok, false);
  assert.equal(bad.violations[0].delta, '100');
});

test('L4.4 no-negative: customer ok / negative customer fails / house negative allowed', () => {
  const ok = inv.checkNoNegativeBalances([
    { accountId: cust('spendable'), balance: 50000n },
    { accountId: cust('earn'), balance: 0n },
  ]);
  assert.equal(ok.ok, true);

  const bad = inv.checkNoNegativeBalances([{ accountId: cust('spendable'), balance: -50n }]);
  assert.equal(bad.ok, false);

  const house = inv.checkNoNegativeBalances([{ accountId: 'meridian:fbo_usd', balance: -999n }]);
  assert.equal(house.ok, true); // house accounts may be negative
});

test('L4.5 reward funding: credit-to-customer ok, debit-customer fails', () => {
  const ok = inv.checkRewardFunding([
    { entryId: 'r1', postings: [
      { account_id: cust('spendable'), amount: 100n },
      { account_id: 'meridian:rewards_expense', amount: -100n },
    ] },
  ]);
  assert.equal(ok.ok, true);

  const bad = inv.checkRewardFunding([
    { entryId: 'r2', postings: [
      { account_id: cust('spendable'), amount: -100n },
      { account_id: 'meridian:rewards_expense', amount: 100n },
    ] },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.violations[0].scope, 'r2');
});

test('L4.6 provisional SLA: within ok, breach fails, inconsistent state fails', () => {
  const now = 1_000_000_000;
  const within = inv.checkProvisionalSla(
    [{ entryId: 'p1', kind: 'send', status: 'provisional', createdAt: now - 1000, resolvedAt: null }],
    now,
    { defaultSlaMs: 5000 }
  );
  assert.equal(within.ok, true);

  const breach = inv.checkProvisionalSla(
    [{ entryId: 'p2', kind: 'send', status: 'provisional', createdAt: now - 10000, resolvedAt: null }],
    now,
    { defaultSlaMs: 5000 }
  );
  assert.equal(breach.ok, false);

  const inconsistent = inv.checkProvisionalSla(
    [{ entryId: 'p3', kind: 'send', status: 'provisional', createdAt: now - 100, resolvedAt: now }],
    now,
    { defaultSlaMs: 5000 }
  );
  assert.equal(inconsistent.ok, false);
});

test('checkAll aggregates across supplied checks', () => {
  const out = inv.checkAll({
    postings: [
      { entryId: 'e1', asset: 'USD', amount: -100n },
      { entryId: 'e1', asset: 'USD', amount: 100n },
    ],
    balances: [{ accountId: cust('spendable'), balance: 100n }],
    customerUsdSubLedger: 100n,
    fboOmnibusBalance: 100n,
  });
  assert.equal(out.ok, true);
  assert.ok(out.results.length >= 3);
});
