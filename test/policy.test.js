'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/policy');

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function ctx(over = {}) {
  return {
    now: NOW,
    amountBaseUnits: 10000, // $100
    destination: { allowlisted: false, preexisting: true, firstSeenAt: NOW - DAY },
    recentSends: [],
    config: {},
    ...over,
  };
}

test('pre-existing (seeded) recipient -> allow (smoke-compat)', () => {
  const d = policy.evaluateSend(ctx());
  assert.equal(d.decision, 'allow');
  assert.equal(d.releaseAfter, null);
});

test('allowlisted recipient -> allow with ALLOWLISTED reason', () => {
  const d = policy.evaluateSend(ctx({ destination: { allowlisted: true, preexisting: false, firstSeenAt: NOW } }));
  assert.equal(d.decision, 'allow');
  assert.ok(d.reasons.includes('ALLOWLISTED'));
});

test('brand-new destination -> hold + step-up + 24h release', () => {
  const d = policy.evaluateSend(ctx({ destination: { allowlisted: false, preexisting: false, firstSeenAt: NOW } }));
  assert.equal(d.decision, 'hold');
  assert.equal(d.requiresStepUp, true);
  assert.ok(d.reasons.includes('NEW_DESTINATION'));
  assert.equal(d.releaseAfter.ms, DAY);
});

test('unknown destination (no recipient row) -> hold', () => {
  const d = policy.evaluateSend(ctx({ destination: { allowlisted: false, preexisting: false, firstSeenAt: null } }));
  assert.equal(d.decision, 'hold');
});

test('destination first seen older than hold -> known -> allow', () => {
  const d = policy.evaluateSend(ctx({ destination: { allowlisted: false, preexisting: false, firstSeenAt: NOW - DAY - 1 } }));
  assert.equal(d.decision, 'allow');
});

test('over per-tx cap -> deny (wins over a known destination)', () => {
  const d = policy.evaluateSend(ctx({ amountBaseUnits: 200000, config: { perTxCapBaseUnits: 100000 } }));
  assert.equal(d.decision, 'deny');
  assert.ok(d.reasons.includes('PER_TX_CAP'));
});

test('velocity sum breach on a known destination -> hold', () => {
  const d = policy.evaluateSend(
    ctx({
      amountBaseUnits: 60000,
      recentSends: [{ amountBaseUnits: 60000, at: NOW - 1000 }],
      config: { velocitySumCapBaseUnits: 100000 },
    })
  );
  assert.equal(d.decision, 'hold');
  assert.ok(d.reasons.includes('VELOCITY_SUM'));
});

test('velocity count breach -> hold', () => {
  const d = policy.evaluateSend(
    ctx({
      recentSends: [
        { amountBaseUnits: 100, at: NOW - 1000 },
        { amountBaseUnits: 100, at: NOW - 2000 },
      ],
      config: { velocityCountCap: 2 },
    })
  );
  assert.equal(d.decision, 'hold');
  assert.ok(d.reasons.includes('VELOCITY_COUNT'));
});

test('stale sends outside the window are ignored -> allow', () => {
  const d = policy.evaluateSend(
    ctx({
      amountBaseUnits: 60000,
      recentSends: [{ amountBaseUnits: 60000, at: NOW - DAY - 5000 }], // outside 24h
      config: { velocitySumCapBaseUnits: 100000 },
    })
  );
  assert.equal(d.decision, 'allow');
});

test('BigInt wei amount over an ETH cap -> deny', () => {
  const oneEth = 1_000_000_000_000_000_000n;
  const d = policy.evaluateSend(
    ctx({
      amountBaseUnits: 2n * oneEth,
      destination: { allowlisted: false, preexisting: true, firstSeenAt: NOW - DAY },
      config: { perTxCapBaseUnits: oneEth },
    })
  );
  assert.equal(d.decision, 'deny');
});
