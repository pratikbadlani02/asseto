'use strict';

/*
 * DB-aware glue around the pure invariants.
 *
 *  - assertWriteTime(): synchronous, in-memory, called INSIDE withTransaction
 *    after the postings are built but BEFORE they hit the DB.  Runs the
 *    write-time-checkable invariants (L4.1 balance, L4.4 no-negative-customer,
 *    and L4.5 for reward entries).  A violation is OUR bug, not user input, so
 *    it throws with err.status = 500 -> the whole transaction rolls back.
 *
 *  - reconcile(): scheduled, read-only.  Loads snapshots via injected loaders
 *    and runs the reconciliation-time invariants (L4.2 reserves, L4.3 FBO,
 *    L4.6 provisional SLA).  Never posts corrections itself — it reports.
 */

const inv = require('./invariants');

function fail(message) {
  const e = new Error(`Solvency invariant violated: ${message}`);
  e.status = 500;
  e.invariant = true;
  return e;
}

/*
 * postings: [{ account_id, asset, amount: bigint }]  (one entry)
 * affectedBalances: [{ accountId, balance: bigint }]  (post-op customer balances)
 * opts.kind: the journal kind (so reward entries also get L4.5 checked)
 */
function assertWriteTime(postings, affectedBalances = [], opts = {}) {
  // L4.1 — balance per asset for this single synthetic entry.
  const tagged = postings.map((p) => ({ entryId: 'write', asset: p.asset, amount: p.amount }));
  const balance = inv.checkEntryBalances(tagged);
  if (!balance.ok) throw fail(balance.violations[0].message);

  // L4.4 — no customer balance left negative.
  const negative = inv.checkNoNegativeBalances(affectedBalances);
  if (!negative.ok) throw fail(negative.violations[0].message);

  // L4.5 — a reward entry must not debit a customer account.
  if (opts.kind === 'reward') {
    const reward = inv.checkRewardFunding([{ entryId: 'write', postings }]);
    if (!reward.ok) throw fail(reward.violations[0].message);
  }
  return true;
}

/*
 * loaders: {
 *   subLedgerByAsset(): Promise<{asset: bigint}>,
 *   onChainByAsset(): Promise<{asset: bigint}>,
 *   inFlightByAsset?(): Promise<{asset: bigint}>,
 *   customerUsdSubLedger(): Promise<bigint>,
 *   fboOmnibusBalance(): Promise<bigint>,
 *   provisionalEntries(): Promise<entry[]>,
 * }
 * Loaders are injected so this stays testable and so the chain-RPC / partner-
 * bank feeds (deferred per spec §6) can be wired in without touching this file.
 */
async function reconcile(loaders = {}, opts = {}) {
  const snapshot = {};
  if (loaders.subLedgerByAsset && loaders.onChainByAsset) {
    snapshot.subLedgerByAsset = await loaders.subLedgerByAsset();
    snapshot.onChainByAsset = await loaders.onChainByAsset();
    snapshot.inFlightByAsset = loaders.inFlightByAsset ? await loaders.inFlightByAsset() : {};
  }
  if (loaders.customerUsdSubLedger && loaders.fboOmnibusBalance) {
    snapshot.customerUsdSubLedger = await loaders.customerUsdSubLedger();
    snapshot.fboOmnibusBalance = await loaders.fboOmnibusBalance();
  }
  if (loaders.provisionalEntries) {
    snapshot.provisionalEntries = await loaders.provisionalEntries();
    snapshot.now = opts.now != null ? opts.now : Date.now();
  }
  if (loaders.readModel && loaders.journalSums) {
    snapshot.readModel = await loaders.readModel();
    snapshot.journalSums = await loaders.journalSums();
  }
  return inv.checkAll(snapshot, opts);
}

module.exports = { assertWriteTime, reconcile };
