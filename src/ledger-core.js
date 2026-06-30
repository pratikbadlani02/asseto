'use strict';

/*
 * Pure double-entry primitives.  No DB, no I/O.
 *
 * A journal ENTRY is a set of POSTINGS that must net to zero per asset
 * (blueprint invariant #1 / PRD L.4.1).  Customer money lives in `cust:`
 * accounts; Meridian's own accounts live under `meridian:`.  Nothing is created
 * or destroyed — value only moves between accounts.
 *
 *   posting = { account_id: string, asset: string, amount: bigint }   // signed
 */

// cust:<uuid>:spendable | cust:<uuid>:earn | meridian:<name>
const ACCOUNT_RE = /^(cust:[0-9a-f-]{36}:(spendable|earn)|meridian:[a-z_]+)$/;

function assertAccountId(id) {
  if (typeof id !== 'string' || !ACCOUNT_RE.test(id)) {
    throw new Error(`Invalid ledger account id: ${id}`);
  }
  return id;
}

function isCustomerAccount(id) {
  return typeof id === 'string' && id.startsWith('cust:');
}

function custAccount(userId, bucket) {
  if (bucket !== 'spendable' && bucket !== 'earn') {
    throw new Error(`Unknown customer bucket: ${bucket}`);
  }
  return assertAccountId(`cust:${userId}:${bucket}`);
}

/*
 * Throw unless `postings` form a valid, balanced entry:
 *  - every account id is well-formed,
 *  - every amount is a BigInt (no Number drift),
 *  - the signed amounts sum to exactly 0n for each asset.
 */
function assertBalanced(postings) {
  if (!Array.isArray(postings) || postings.length === 0) {
    throw new Error('A journal entry needs at least one posting');
  }
  const sums = new Map();
  for (const p of postings) {
    assertAccountId(p.account_id);
    if (typeof p.amount !== 'bigint') {
      throw new Error(`Posting amount must be a BigInt (account ${p.account_id})`);
    }
    if (!p.asset || typeof p.asset !== 'string') {
      throw new Error(`Posting needs an asset (account ${p.account_id})`);
    }
    sums.set(p.asset, (sums.get(p.asset) || 0n) + p.amount);
  }
  for (const [asset, total] of sums) {
    if (total !== 0n) {
      throw new Error(`Entry does not balance for ${asset}: net ${total.toString()} (must be 0)`);
    }
  }
  return true;
}

/* Return a sign-flipped copy of the postings (for a reversing entry). */
function negate(postings) {
  return postings.map((p) => ({ ...p, amount: -p.amount }));
}

/*
 * Build the balanced postings for a legacy single-currency (USD) balance
 * change, given the deltas the existing money op already computed.  Deltas are
 * JS integers in cents; the returned posting amounts are BigInt.
 *
 *  - topup    : customer spendable up,  meridian:onramp_clearing down
 *  - transfer : customer spendable down, meridian:fbo_usd up
 *  - earn     : moves between the customer's own spendable/earn buckets (net 0)
 */
function postingsForBalanceChange({ userId, category, spendableDelta, earnDelta }) {
  const postings = [];
  if (spendableDelta) {
    postings.push({ account_id: custAccount(userId, 'spendable'), asset: 'USD', amount: BigInt(spendableDelta) });
  }
  if (earnDelta) {
    postings.push({ account_id: custAccount(userId, 'earn'), asset: 'USD', amount: BigInt(earnDelta) });
  }

  let kind;
  if (category === 'topup') kind = 'topup';
  else if (category === 'transfer') kind = 'send';
  else if (category === 'earn') kind = earnDelta > 0 ? 'earn_in' : 'earn_out';
  else kind = 'adjust';

  const net = spendableDelta + earnDelta;
  if (net !== 0) {
    let counter;
    if (category === 'topup') counter = 'meridian:onramp_clearing';
    else if (category === 'transfer') counter = 'meridian:fbo_usd';
    else counter = 'meridian:suspense';
    postings.push({ account_id: counter, asset: 'USD', amount: BigInt(-net) });
  }

  if (postings.length) assertBalanced(postings);
  return { kind, postings };
}

module.exports = {
  ACCOUNT_RE,
  assertAccountId,
  isCustomerAccount,
  custAccount,
  assertBalanced,
  negate,
  postingsForBalanceChange,
};
