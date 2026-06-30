'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const inv = require('../src/invariants');
const hooks = require('../src/invariants-hooks');

const UID = '11111111-1111-1111-1111-111111111111';
const cust = (b) => `cust:${UID}:${b}`;

test('L4.7 read-model consistency: matching read model and journal sums pass', () => {
  const r = inv.checkReadModelConsistency(
    [{ accountId: cust('spendable'), balance: 37950n }, { accountId: cust('earn'), balance: 15000n }],
    [{ accountId: cust('spendable'), sum: 37950n }, { accountId: cust('earn'), sum: 15000n }]
  );
  assert.equal(r.ok, true);
  assert.equal(r.checked, 2);
});

test('L4.7 read-model consistency: drift between accounts.* and journal fails', () => {
  const r = inv.checkReadModelConsistency(
    [{ accountId: cust('spendable'), balance: 37950n }],
    [{ accountId: cust('spendable'), sum: 37900n }] // journal short by 50
  );
  assert.equal(r.ok, false);
  assert.equal(r.violations[0].invariant, 'L4.7');
  assert.equal(r.violations[0].delta, '-50');
});

test('L4.7: a read-model account missing from the journal is treated as 0 (drift)', () => {
  const r = inv.checkReadModelConsistency([{ accountId: cust('spendable'), balance: 100n }], []);
  assert.equal(r.ok, false);
  assert.equal(r.violations[0].actual, '0');
});

test('reconcile(): composes loaders and reports a clean snapshot as ok', async () => {
  const out = await hooks.reconcile(
    {
      subLedgerByAsset: async () => ({ USDC: 1_000_000n }),
      onChainByAsset: async () => ({ USDC: 1_000_000n }),
      inFlightByAsset: async () => ({ USDC: 0n }),
      customerUsdSubLedger: async () => 482050n,
      fboOmnibusBalance: async () => 482050n,
      readModel: async () => [{ accountId: cust('spendable'), balance: 482050n }],
      journalSums: async () => [{ accountId: cust('spendable'), sum: 482050n }],
      provisionalEntries: async () => [
        { entryId: 'e1', kind: 'send', status: 'settled', createdAt: 0, resolvedAt: 1 },
      ],
    },
    { now: 1000, sla: { defaultSlaMs: 5000 } }
  );
  assert.equal(out.ok, true);
  // proves the previously-uncalled reconcile glue actually runs every check
  const invariants = out.results.map((r) => r.invariant).sort();
  assert.deepEqual(invariants, ['L4.2', 'L4.3', 'L4.6', 'L4.7']);
});

test('reconcile(): surfaces an under-reserved insolvency and a read-model drift together', async () => {
  const out = await hooks.reconcile(
    {
      subLedgerByAsset: async () => ({ USDC: 1_000_000n }),
      onChainByAsset: async () => ({ USDC: 900_000n }), // 100k short -> insolvent
      readModel: async () => [{ accountId: cust('spendable'), balance: 100n }],
      journalSums: async () => [{ accountId: cust('spendable'), sum: 90n }], // 10 drift
    },
    {}
  );
  assert.equal(out.ok, false);
  const kinds = out.violations.map((v) => v.invariant);
  assert.ok(kinds.includes('L4.2')); // under-reserved
  assert.ok(kinds.includes('L4.7')); // read-model drift
});
