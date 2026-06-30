'use strict';

/*
 * Multi-asset integer money model.  PURE: no DB, no clock, no I/O, no floats.
 *
 * Every amount is an INTEGER number of base units (cents, micro-USDC, satoshis,
 * wei).  Fiat/stablecoins (USD, USDC) fit safely in a JS Number; BTC/ETH base
 * units do not, so those assets are represented as BigInt.  Display strings are
 * built with integer divmod — never toFixed/parseFloat — so a value can round-
 * trip parse->format without drift.
 *
 * This is the enforcement of blueprint invariant #3 ("integer base units, never
 * floats") and the substrate the double-entry ledger posts in.
 */

class MoneyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'MoneyError';
    this.code = code; // 'UNKNOWN_ASSET'|'PRECISION'|'NEGATIVE'|'OVERFLOW'|'FLOAT_UNSAFE'|'BAD_INPUT'
  }
}

const ASSETS = Object.freeze({
  USD:  { symbol: 'USD',  decimals: 2,  base: 100n,                       storage: 'number', kind: 'fiat',   maxUnits: 100_000_000_000n },
  USDC: { symbol: 'USDC', decimals: 6,  base: 1_000_000n,                 storage: 'number', kind: 'stable', maxUnits: 1_000_000_000_000_000n },
  BTC:  { symbol: 'BTC',  decimals: 8,  base: 100_000_000n,              storage: 'bigint', kind: 'crypto', maxUnits: 2_100_000_000_000_000n },
  ETH:  { symbol: 'ETH',  decimals: 18, base: 1_000_000_000_000_000_000n, storage: 'bigint', kind: 'crypto', maxUnits: 1_000_000_000n * 1_000_000_000_000_000_000n },
});

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Resolve a symbol string or an asset object to the canonical asset object. */
function assetOf(sym) {
  if (sym && typeof sym === 'object' && sym.symbol) {
    const a = ASSETS[sym.symbol];
    if (!a) throw new MoneyError('UNKNOWN_ASSET', `Unknown asset: ${sym.symbol}`);
    return a;
  }
  const a = ASSETS[sym];
  if (!a) throw new MoneyError('UNKNOWN_ASSET', `Unknown asset: ${sym}`);
  return a;
}

function isNumberAsset(asset) {
  return assetOf(asset).storage === 'number';
}

/** Coerce a value already in base units to BigInt, rejecting unsafe floats. */
function toBig(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new MoneyError('BAD_INPUT', 'Not a finite number');
    if (!Number.isInteger(v)) throw new MoneyError('FLOAT_UNSAFE', `Refusing non-integer base units: ${v}`);
    return BigInt(v);
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  throw new MoneyError('BAD_INPUT', `Cannot coerce to integer base units: ${v}`);
}

/** Convert a BigInt base-unit amount to the asset's storage type (Number or BigInt). */
function toStorage(big, asset) {
  const a = assetOf(asset);
  if (a.storage === 'number') {
    if (big > MAX_SAFE || big < -MAX_SAFE) {
      throw new MoneyError('OVERFLOW', `Value exceeds Number-safe range for ${a.symbol}`);
    }
    return Number(big);
  }
  return big;
}

function assertInRange(big, asset) {
  const a = assetOf(asset);
  if (big < 0n) throw new MoneyError('NEGATIVE', `Negative amount not allowed for ${a.symbol}`);
  if (big > a.maxUnits) throw new MoneyError('OVERFLOW', `Amount exceeds max units for ${a.symbol}`);
}

/*
 * Parse a HUMAN amount in major units (dollars, whole BTC) to integer base
 * units.  Strings may carry up to `decimals` fractional digits.  A non-integer
 * Number is rejected as FLOAT_UNSAFE (pass a string for fractional amounts); a
 * string with too many fractional digits is rejected as PRECISION.
 */
function parse(human, asset) {
  const a = assetOf(asset);
  let str;
  if (typeof human === 'number') {
    if (!Number.isFinite(human)) throw new MoneyError('BAD_INPUT', 'Not a finite number');
    if (!Number.isInteger(human)) throw new MoneyError('FLOAT_UNSAFE', `Pass fractional amounts as strings, not floats: ${human}`);
    str = String(human);
  } else if (typeof human === 'string') {
    str = human.trim();
  } else {
    throw new MoneyError('BAD_INPUT', 'Amount must be a string or integer number');
  }

  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) throw new MoneyError('BAD_INPUT', `Not a decimal amount: ${str}`);
  const neg = m[1] === '-';
  const whole = m[2];
  const frac = m[3] || '';
  if (frac.length > a.decimals) {
    throw new MoneyError('PRECISION', `${a.symbol} supports ${a.decimals} decimals; got "${str}"`);
  }
  const padded = (frac + '0'.repeat(a.decimals)).slice(0, a.decimals);
  let big = BigInt(whole + padded);
  if (neg) big = -big;
  assertInRange(big, a);
  return toStorage(big, a);
}

/* Format integer base units to a human string via integer divmod. */
function format(base, asset, opts = {}) {
  const a = assetOf(asset);
  let b = toBig(base);
  if (a.storage === 'number' && (b > MAX_SAFE || b < -MAX_SAFE)) {
    throw new MoneyError('OVERFLOW', `Value exceeds Number-safe range for ${a.symbol}`);
  }
  const neg = b < 0n;
  if (neg) b = -b;
  const whole = b / a.base;
  const frac = b % a.base;
  const fracStr = frac.toString().padStart(a.decimals, '0');
  let out = a.decimals > 0 ? `${whole}.${fracStr}` : `${whole}`;
  if (neg) out = '-' + out;
  if (opts.symbol) out += ` ${a.symbol}`;
  return out;
}

function add(x, y, asset) {
  const a = assetOf(asset);
  const sum = toBig(x) + toBig(y);
  assertInRange(sum, a);
  return toStorage(sum, a);
}

function sub(x, y, asset) {
  const a = assetOf(asset);
  const diff = toBig(x) - toBig(y);
  if (diff < 0n) throw new MoneyError('NEGATIVE', `Result would be negative for ${a.symbol}`);
  assertInRange(diff, a);
  return toStorage(diff, a);
}

/* Multiply base units by a basis-point scalar, flooring toward zero. */
function mul(base, scalarBps, asset) {
  const a = assetOf(asset);
  const b = toBig(base);
  const bps = toBig(scalarBps);
  const out = (b * bps) / 10_000n; // BigInt division truncates toward zero
  assertInRange(out < 0n ? -out : out, a);
  return toStorage(out, a);
}

/*
 * Convert `amount` (base units of fromAsset) into toAsset, applying a spread.
 * `rate` is an integer: the number of toAsset BASE units per ONE WHOLE unit of
 * fromAsset (e.g. BTC->USD at $65,000 => rate = 6_500_000 cents).  Returns three
 * distinct integers so spread can become its own ledger posting (blueprint L.3):
 *   gross === net + spread, exactly.
 */
function convert(amount, fromAsset, toAsset, rate, spreadBps) {
  const from = assetOf(fromAsset);
  const to = assetOf(toAsset);
  const amt = toBig(amount);
  if (amt < 0n) throw new MoneyError('NEGATIVE', 'Cannot convert a negative amount');
  const r = toBig(rate);
  const bps = toBig(spreadBps);
  if (bps < 0n || bps > 10_000n) throw new MoneyError('BAD_INPUT', 'spreadBps must be 0..10000');
  const gross = (amt * r) / from.base;
  const spread = (gross * bps) / 10_000n;
  const net = gross - spread;
  if (net > to.maxUnits) throw new MoneyError('OVERFLOW', `Converted amount exceeds max units for ${to.symbol}`);
  return { gross, spread, net };
}

module.exports = {
  ASSETS, MAX_SAFE, MoneyError,
  assetOf, isNumberAsset, toBig,
  parse, format, add, sub, mul, convert,
};
