'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/ledger-core');

const UID = '11111111-1111-1111-1111-111111111111';

test('assertAccountId accepts well-formed ids', () => {
  assert.equal(core.assertAccountId(`cust:${UID}:spendable`), `cust:${UID}:spendable`);
  assert.equal(core.assertAccountId(`cust:${UID}:earn`), `cust:${UID}:earn`);
  assert.equal(core.assertAccountId('meridian:fbo_usd'), 'meridian:fbo_usd');
  assert.equal(core.assertAccountId('meridian:onramp_clearing'), 'meridian:onramp_clearing');
});

test('assertAccountId rejects malformed ids', () => {
  assert.throws(() => core.assertAccountId('cust:not-a-uuid:spendable'));
  assert.throws(() => core.assertAccountId('cust:' + UID + ':checking'));
  assert.throws(() => core.assertAccountId('meridian:FBO'));
  assert.throws(() => core.assertAccountId('random'));
});

test('custAccount builds and validates', () => {
  assert.equal(core.custAccount(UID, 'spendable'), `cust:${UID}:spendable`);
  assert.throws(() => core.custAccount(UID, 'checking'));
});

test('isCustomerAccount', () => {
  assert.equal(core.isCustomerAccount(`cust:${UID}:spendable`), true);
  assert.equal(core.isCustomerAccount('meridian:fbo_usd'), false);
});

test('assertBalanced passes a balanced multi-asset entry', () => {
  const postings = [
    { account_id: `cust:${UID}:spendable`, asset: 'USD', amount: -12050n },
    { account_id: 'meridian:fbo_usd', asset: 'USD', amount: 12050n },
  ];
  assert.equal(core.assertBalanced(postings), true);
});

test('assertBalanced throws on nonzero per-asset sum', () => {
  const postings = [
    { account_id: `cust:${UID}:spendable`, asset: 'USD', amount: -12050n },
    { account_id: 'meridian:fbo_usd', asset: 'USD', amount: 12000n },
  ];
  assert.throws(() => core.assertBalanced(postings), /does not balance/);
});

test('assertBalanced throws on non-BigInt amount', () => {
  const postings = [
    { account_id: `cust:${UID}:spendable`, asset: 'USD', amount: -12050 },
    { account_id: 'meridian:fbo_usd', asset: 'USD', amount: 12050n },
  ];
  assert.throws(() => core.assertBalanced(postings), /BigInt/);
});

test('negate flips signs and round-trips to balanced', () => {
  const postings = [
    { account_id: `cust:${UID}:spendable`, asset: 'USD', amount: 50000n },
    { account_id: 'meridian:onramp_clearing', asset: 'USD', amount: -50000n },
  ];
  const neg = core.negate(postings);
  assert.equal(neg[0].amount, -50000n);
  assert.equal(neg[1].amount, 50000n);
  assert.equal(core.assertBalanced(neg), true);
});

test('postingsForBalanceChange: add (topup)', () => {
  const { kind, postings } = core.postingsForBalanceChange({ userId: UID, category: 'topup', spendableDelta: 50000, earnDelta: 0 });
  assert.equal(kind, 'topup');
  assert.equal(postings.length, 2);
  assert.equal(core.assertBalanced(postings), true);
  const counter = postings.find((p) => p.account_id === 'meridian:onramp_clearing');
  assert.equal(counter.amount, -50000n);
});

test('postingsForBalanceChange: send (transfer)', () => {
  const { kind, postings } = core.postingsForBalanceChange({ userId: UID, category: 'transfer', spendableDelta: -12050, earnDelta: 0 });
  assert.equal(kind, 'send');
  assert.equal(core.assertBalanced(postings), true);
  const counter = postings.find((p) => p.account_id === 'meridian:fbo_usd');
  assert.equal(counter.amount, 12050n);
});

test('postingsForBalanceChange: earn in/out are internal (net zero, no house leg)', () => {
  const inn = core.postingsForBalanceChange({ userId: UID, category: 'earn', spendableDelta: -20000, earnDelta: 20000 });
  assert.equal(inn.kind, 'earn_in');
  assert.equal(inn.postings.length, 2);
  assert.equal(core.assertBalanced(inn.postings), true);

  const out = core.postingsForBalanceChange({ userId: UID, category: 'earn', spendableDelta: 5000, earnDelta: -5000 });
  assert.equal(out.kind, 'earn_out');
  assert.equal(core.assertBalanced(out.postings), true);
});
