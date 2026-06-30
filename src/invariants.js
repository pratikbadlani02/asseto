'use strict';

/*
 * The six solvency invariants from PRD §L.4, as PURE predicates over in-memory
 * ledger snapshots.  No DB, no clock, BigInt-only arithmetic.  Each check
 * returns a CheckResult; checkAll aggregates.
 *
 *   CheckResult = { invariant, ok, checked, violations: Violation[] }
 *   Violation   = { invariant, scope, asset?, expected, actual, delta, message }
 *
 * BigInt fields are stringified in messages (BigInt is not JSON-serializable).
 */

const ASSETS = { USD: { base: 100n }, USDC: { base: 1_000_000n }, BTC: { base: 100_000_000n }, ETH: { base: 1_000_000_000_000_000_000n } };

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v));
const abs = (v) => (v < 0n ? -v : v);
const result = (invariant, violations, checked) => ({ invariant, ok: violations.length === 0, checked, violations });

/* L4.1 — every entry's postings net to zero per asset (tolerance 0). */
function checkEntryBalances(postings) {
  // postings: [{ entryId, asset, amount }]
  const byEntry = new Map();
  for (const p of postings) {
    if (!byEntry.has(p.entryId)) byEntry.set(p.entryId, new Map());
    const m = byEntry.get(p.entryId);
    m.set(p.asset, (m.get(p.asset) || 0n) + big(p.amount));
  }
  const violations = [];
  let checked = 0;
  for (const [entryId, assets] of byEntry) {
    for (const [asset, total] of assets) {
      checked++;
      if (total !== 0n) {
        violations.push({
          invariant: 'L4.1', scope: entryId, asset,
          expected: '0', actual: total.toString(), delta: total.toString(),
          message: `Entry ${entryId} unbalanced for ${asset}: ${total.toString()}`,
        });
      }
    }
  }
  return result('L4.1', violations, checked);
}

/*
 * L4.2 — customer crypto liabilities == on-chain holdings + in-flight, per
 * asset, within tolerance (bps of liabilities, with an absolute floor).
 * Two-sided: UNDER-RESERVED (insolvent) and OVER-RESERVED (beyond band).
 */
function checkReserves(subLedgerByAsset, onChainByAsset, inFlightByAsset = {}, opts = {}) {
  const toleranceBps = big(opts.toleranceBps || 0);
  const absFloorByAsset = opts.absFloorByAsset || {};
  const violations = [];
  let checked = 0;
  const assets = new Set([...Object.keys(subLedgerByAsset), ...Object.keys(onChainByAsset)]);
  for (const asset of assets) {
    checked++;
    const liab = big(subLedgerByAsset[asset] || 0n);
    const avail = big(onChainByAsset[asset] || 0n) + big(inFlightByAsset[asset] || 0n);
    const floor = big(absFloorByAsset[asset] || 0n);
    const band = (abs(liab) * toleranceBps) / 10_000n;
    const tol = band > floor ? band : floor;
    const delta = avail - liab; // negative => short
    if (delta < -tol) {
      violations.push({ invariant: 'L4.2', scope: 'UNDER-RESERVED', asset, expected: liab.toString(), actual: avail.toString(), delta: delta.toString(), message: `Under-reserved ${asset} by ${(-delta).toString()}` });
    } else if (delta > tol) {
      violations.push({ invariant: 'L4.2', scope: 'OVER-RESERVED', asset, expected: liab.toString(), actual: avail.toString(), delta: delta.toString(), message: `Over-reserved ${asset} by ${delta.toString()}` });
    }
  }
  return result('L4.2', violations, checked);
}

/* L4.3 — customer USD sub-ledger == FBO omnibus balance (exact unless tolerance). */
function checkFboReconciliation(customerUsdSubLedger, fboOmnibusBalance, opts = {}) {
  const tol = big(opts.toleranceCents || 0);
  const liab = big(customerUsdSubLedger);
  const fbo = big(fboOmnibusBalance);
  const delta = fbo - liab;
  const violations = [];
  if (abs(delta) > tol) {
    violations.push({ invariant: 'L4.3', scope: 'FBO', asset: 'USD', expected: liab.toString(), actual: fbo.toString(), delta: delta.toString(), message: `FBO omnibus off by ${delta.toString()} cents` });
  }
  return result('L4.3', violations, 1);
}

/* L4.4 — no CUSTOMER account balance is negative (house accounts may be). */
function checkNoNegativeBalances(balances) {
  // balances: [{ accountId, balance }]
  const violations = [];
  let checked = 0;
  for (const b of balances) {
    const isCustomer = typeof b.accountId === 'string' && b.accountId.startsWith('cust:');
    if (!isCustomer) continue;
    checked++;
    const bal = big(b.balance);
    if (bal < 0n) {
      violations.push({ invariant: 'L4.4', scope: b.accountId, expected: '>=0', actual: bal.toString(), delta: bal.toString(), message: `Customer account ${b.accountId} negative: ${bal.toString()}` });
    }
  }
  return result('L4.4', violations, checked);
}

/* L4.5 — a reward/yield entry must never DEBIT a customer principal account. */
function checkRewardFunding(rewardEntries) {
  // rewardEntries: [{ entryId, postings: [{ account_id, amount }] }]
  const violations = [];
  let checked = 0;
  for (const e of rewardEntries) {
    for (const p of e.postings) {
      checked++;
      const isCustomer = typeof p.account_id === 'string' && p.account_id.startsWith('cust:');
      if (isCustomer && big(p.amount) < 0n) {
        violations.push({ invariant: 'L4.5', scope: e.entryId, expected: 'credit-only to customer', actual: big(p.amount).toString(), delta: big(p.amount).toString(), message: `Reward entry ${e.entryId} debits customer account ${p.account_id}` });
      }
    }
  }
  return result('L4.5', violations, checked);
}

/*
 * L4.6 — every provisional entry resolves to settled/reversed within an SLA,
 * and status is consistent with its resolution timestamps.
 *   entries: [{ entryId, kind, status, createdAt, resolvedAt }]   (ms epochs)
 */
function checkProvisionalSla(entries, now, opts = {}) {
  const defaultSla = Number(opts.defaultSlaMs || 24 * 60 * 60 * 1000);
  const slaByKind = opts.slaMsByKind || {};
  const violations = [];
  let checked = 0;
  for (const e of entries) {
    checked++;
    if (e.status === 'provisional') {
      if (e.resolvedAt != null) {
        violations.push({ invariant: 'L4.6', scope: e.entryId, expected: 'provisional has no resolvedAt', actual: String(e.resolvedAt), delta: '0', message: `Entry ${e.entryId} is provisional but has resolvedAt` });
        continue;
      }
      const sla = Number(slaByKind[e.kind] != null ? slaByKind[e.kind] : defaultSla);
      const age = now - e.createdAt;
      if (age > sla) {
        violations.push({ invariant: 'L4.6', scope: e.entryId, expected: `age<=${sla}ms`, actual: `${age}ms`, delta: String(age - sla), message: `Provisional entry ${e.entryId} exceeded SLA by ${age - sla}ms` });
      }
    }
  }
  return result('L4.6', violations, checked);
}

/*
 * L4.7 — read-model consistency. The legacy fast read model (accounts.* cents)
 * must equal the sum of journal postings for that customer account. This is the
 * guard against the dual source of truth silently diverging: the journal is the
 * truth, accounts.* is a cache of it, and they must agree to the base unit.
 *   readModel:   [{ accountId, balance }]
 *   journalSums: [{ accountId, sum }]
 */
function checkReadModelConsistency(readModel, journalSums) {
  const jmap = new Map((journalSums || []).map((j) => [j.accountId, big(j.sum)]));
  const violations = [];
  let checked = 0;
  for (const r of readModel) {
    checked++;
    const expected = big(r.balance);
    const actual = jmap.has(r.accountId) ? jmap.get(r.accountId) : 0n;
    if (expected !== actual) {
      violations.push({
        invariant: 'L4.7', scope: r.accountId,
        expected: expected.toString(), actual: actual.toString(), delta: (actual - expected).toString(),
        message: `Read model for ${r.accountId} (${expected.toString()}) != journal sum (${actual.toString()})`,
      });
    }
  }
  return result('L4.7', violations, checked);
}

/* Run whichever checks the snapshot supplies; aggregate. */
function checkAll(snapshot = {}, opts = {}) {
  const results = [];
  if (snapshot.postings) results.push(checkEntryBalances(snapshot.postings));
  if (snapshot.readModel && snapshot.journalSums) {
    results.push(checkReadModelConsistency(snapshot.readModel, snapshot.journalSums));
  }
  if (snapshot.subLedgerByAsset && snapshot.onChainByAsset) {
    results.push(checkReserves(snapshot.subLedgerByAsset, snapshot.onChainByAsset, snapshot.inFlightByAsset, opts.reserves));
  }
  if (snapshot.customerUsdSubLedger != null && snapshot.fboOmnibusBalance != null) {
    results.push(checkFboReconciliation(snapshot.customerUsdSubLedger, snapshot.fboOmnibusBalance, opts.fbo));
  }
  if (snapshot.balances) results.push(checkNoNegativeBalances(snapshot.balances));
  if (snapshot.rewardEntries) results.push(checkRewardFunding(snapshot.rewardEntries));
  if (snapshot.provisionalEntries) results.push(checkProvisionalSla(snapshot.provisionalEntries, snapshot.now, opts.sla));
  const violations = results.flatMap((r) => r.violations);
  return { ok: violations.length === 0, results, violations };
}

module.exports = {
  ASSETS,
  checkEntryBalances,
  checkReserves,
  checkFboReconciliation,
  checkNoNegativeBalances,
  checkRewardFunding,
  checkProvisionalSla,
  checkReadModelConsistency,
  checkAll,
};
