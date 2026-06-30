'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const money = require('../src/money');

const USD = 'USD';
const BTC = 'BTC';
const ETH = 'ETH';
const USDC = 'USDC';

test('parse: USD whole and fractional strings', () => {
  assert.equal(money.parse('500', USD), 50000);
  assert.equal(money.parse('120.50', USD), 12050);
  assert.equal(money.parse('0', USD), 0);
});

test('parse: too many decimals throws PRECISION', () => {
  assert.throws(() => money.parse('0.001', USD), (e) => e.code === 'PRECISION');
});

test('parse: non-integer Number throws FLOAT_UNSAFE', () => {
  assert.throws(() => money.parse(0.1 + 0.2, USD), (e) => e.code === 'FLOAT_UNSAFE');
  assert.throws(() => money.parse(120.5, USD), (e) => e.code === 'FLOAT_UNSAFE');
});

test('parse: negative throws NEGATIVE', () => {
  assert.throws(() => money.parse('-5', USD), (e) => e.code === 'NEGATIVE');
});

test('parse: BTC and ETH return BigInt base units', () => {
  assert.equal(money.parse('1.23456789', BTC), 123456789n);
  assert.equal(money.parse('1', ETH), 1_000_000_000_000_000_000n);
  assert.equal(typeof money.parse('1', BTC), 'bigint');
});

test('parse: BTC above 21M cap throws OVERFLOW', () => {
  assert.throws(() => money.parse('21000001', BTC), (e) => e.code === 'OVERFLOW');
});

test('format: USD divmod, no toFixed drift', () => {
  assert.equal(money.format(50000, USD), '500.00');
  assert.equal(money.format(37950, USD), '379.50');
  assert.equal(money.format(5, USD), '0.05');
});

test('format: BTC and ETH from BigInt', () => {
  assert.equal(money.format(123456789n, BTC), '1.23456789');
  assert.equal(money.format(1_500_000_000_000_000_000n, ETH), '1.500000000000000000');
});

test('format: number-asset value beyond MAX_SAFE throws OVERFLOW', () => {
  assert.throws(() => money.format(money.MAX_SAFE + 1n, USD), (e) => e.code === 'OVERFLOW');
});

test('parse/format round-trip', () => {
  for (const v of ['0.00', '1.00', '999.99', '12345.67']) {
    assert.equal(money.format(money.parse(v, USD), USD), v);
  }
});

test('add / sub', () => {
  assert.equal(money.add(50000, 0, USD), 50000);
  assert.equal(money.sub(50000, 12050, USD), 37950);
});

test('sub below zero throws NEGATIVE', () => {
  assert.throws(() => money.sub(100, 200, USD), (e) => e.code === 'NEGATIVE');
});

test('mul: bps multiply floors toward zero', () => {
  assert.equal(money.mul(50000, 25, USD), 125); // 0.25% of $500 = $1.25
  assert.equal(money.mul(3, 25, USD), 0); // dust floors to 0
});

test('convert: BTC->USD with 50bps spread, gross === net + spread', () => {
  const amount = money.parse('1', BTC); // 1 BTC
  const rate = 6_500_000n; // $65,000 = 6,500,000 cents per whole BTC
  const { gross, spread, net } = money.convert(amount, BTC, USD, rate, 50);
  assert.equal(gross, 6_500_000n);
  assert.equal(spread, 32_500n);
  assert.equal(net, 6_467_500n);
  assert.equal(gross, net + spread);
});

test('convert: USD->USDC at par, no spread', () => {
  const amount = money.parse('500', USD); // 50000 cents
  const { gross, spread, net } = money.convert(amount, USD, USDC, 1_000_000n, 0);
  assert.equal(gross, 500_000_000n); // $500 in micro-USDC
  assert.equal(spread, 0n);
  assert.equal(net, 500_000_000n);
});

test('convert: zero amount -> all zero', () => {
  const { gross, spread, net } = money.convert(0n, BTC, USD, 6_500_000n, 50);
  assert.equal(gross, 0n);
  assert.equal(spread, 0n);
  assert.equal(net, 0n);
});

test('unknown asset throws', () => {
  assert.throws(() => money.parse('1', 'DOGE'), (e) => e.code === 'UNKNOWN_ASSET');
});
