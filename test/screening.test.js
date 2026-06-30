'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const s = require('../src/screening');

const SANCTIONED = '0x722122df12d4e14e13ac3b6895a86e84145b6967'; // Tornado.Cash router (sample)
const CLEAN = '0x000000000000000000000000000000000000a71f';

test('direct OFAC hit -> block (case-insensitive)', () => {
  const d = s.screenAddress({ address: SANCTIONED.toUpperCase() });
  assert.equal(d.decision, 'block');
  assert.ok(d.reasons.includes('OFAC_DIRECT_HIT'));
});

test('clean address -> allow', () => {
  assert.equal(s.screenAddress({ address: CLEAN }).decision, 'allow');
});

test('missing address -> review (fail safe, do not allow)', () => {
  assert.equal(s.screenAddress({ address: '' }).decision, 'review');
  assert.equal(s.screenAddress({ address: null }).decision, 'review');
});

test('cluster directHit from analytics -> block', () => {
  const d = s.screenAddress({ address: CLEAN, exposure: { directHit: true } });
  assert.equal(d.decision, 'block');
  assert.ok(d.reasons.includes('OFAC_CLUSTER_HIT'));
});

test('indirect exposure >= block threshold -> block', () => {
  const d = s.screenAddress({ address: CLEAN, exposure: { sanctionedExposurePct: 60 } });
  assert.equal(d.decision, 'block');
});

test('indirect exposure in review band -> review', () => {
  const d = s.screenAddress({ address: CLEAN, exposure: { sanctionedExposurePct: 20 } });
  assert.equal(d.decision, 'review');
});

test('indirect exposure below review band -> allow', () => {
  const d = s.screenAddress({ address: CLEAN, exposure: { sanctionedExposurePct: 2 } });
  assert.equal(d.decision, 'allow');
});

test('configurable thresholds', () => {
  const d = s.screenAddress({ address: CLEAN, exposure: { sanctionedExposurePct: 5 } }, { reviewExposurePct: 3 });
  assert.equal(d.decision, 'review');
});

test('custom denylist is honored', () => {
  const d = s.screenAddress({ address: CLEAN, denylist: [CLEAN] });
  assert.equal(d.decision, 'block');
});

test('isSanctioned helper', () => {
  assert.equal(s.isSanctioned(SANCTIONED), true);
  assert.equal(s.isSanctioned(CLEAN), false);
});
