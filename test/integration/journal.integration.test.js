'use strict';

/*
 * DB-INTEGRATION tests for the double-entry journal and its Postgres-level
 * guarantees (append-only triggers, deferred per-asset balance trigger, status
 * lifecycle).  These need a live Postgres.  They SELF-SKIP when DATABASE_URL is
 * unset, so the default `npm test` (pure units) stays database-free; CI sets
 * DATABASE_URL and runs them via `npm run test:integration`.
 *
 * db.js calls process.exit(1) at require-time if DATABASE_URL is missing, so all
 * requires are LAZY (inside the guarded tests) — never at module top level.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const HAS_DB = !!process.env.DATABASE_URL;
const skip = HAS_DB ? false : 'no DATABASE_URL (integration tests run in CI)';

let db, ledger, core, migrate, userId;

before(async () => {
  if (!HAS_DB) return;
  db = require('../../src/db');
  ledger = require('../../src/ledger');
  core = require('../../src/ledger-core');
  ({ migrate } = require('../../src/migrate'));
  await migrate(); // idempotent schema
  const u = await db.query(
    `INSERT INTO users (username, display_name, pin_hash)
     VALUES ($1,$2,$3) RETURNING id`,
    [`itest_${Date.now().toString(36)}`, 'Integration Test', 'x']
  );
  userId = u.rows[0].id;
  await db.query(`INSERT INTO accounts (user_id) VALUES ($1)`, [userId]);
});

after(async () => {
  if (!HAS_DB || !db) return;
  // The journal is append-only BY DESIGN: journal_postings/journal_entries have
  // immutability triggers that reject DELETE, and journal_entries.user_id is
  // ON DELETE RESTRICT — so we intentionally do NOT (and cannot) delete this
  // user's ledger history. The CI Postgres service is ephemeral and every run
  // uses a fresh unique username, so leftover rows are harmless. Just close the
  // pool. (Deleting the user here would hit the RESTRICT FK and fail the job.)
  await db.pool.end();
});

test('postEntry writes a balanced entry whose postings sum to zero', { skip }, async () => {
  const { kind, postings } = core.postingsForBalanceChange({
    userId, category: 'topup', spendableDelta: 50000, earnDelta: 0,
  });
  const { entryId } = await db.withTransaction((c) =>
    ledger.postEntry(c, { userId, kind, status: 'provisional', postings })
  );
  const sum = await db.query(
    `SELECT asset, sum(amount) AS net FROM journal_postings WHERE entry_id = $1 GROUP BY asset`,
    [entryId]
  );
  assert.equal(sum.rows.length, 1);
  assert.equal(sum.rows[0].net, '0');

  // The customer leg reconciles to the +$500 spendable credit.
  const cust = await db.query(
    `SELECT sum(amount) AS bal FROM journal_postings WHERE entry_id = $1 AND account_id = $2`,
    [entryId, core.custAccount(userId, 'spendable')]
  );
  assert.equal(cust.rows[0].bal, '50000');
});

test('deferred balance trigger rejects an unbalanced entry at COMMIT', { skip }, async () => {
  await assert.rejects(
    db.withTransaction(async (c) => {
      const e = await c.query(
        `INSERT INTO journal_entries (user_id, kind, status) VALUES ($1,'topup','provisional') RETURNING id`,
        [userId]
      );
      const id = e.rows[0].id;
      // Two postings that DO NOT net to zero — the deferred constraint trigger
      // must fire at COMMIT and abort the transaction.
      await c.query(
        `INSERT INTO journal_postings (entry_id, account_id, asset, amount) VALUES
           ($1, $2, 'USD', -50000), ($1, 'meridian:onramp_clearing', 'USD', 49999)`,
        [id, core.custAccount(userId, 'spendable')]
      );
    }),
    /does not balance/
  );
});

test('journal_postings is append-only (UPDATE and DELETE rejected)', { skip }, async () => {
  const { postings } = core.postingsForBalanceChange({ userId, category: 'topup', spendableDelta: 100, earnDelta: 0 });
  const { entryId } = await db.withTransaction((c) =>
    ledger.postEntry(c, { userId, kind: 'topup', postings })
  );
  await assert.rejects(
    db.query(`UPDATE journal_postings SET amount = 0 WHERE entry_id = $1`, [entryId]),
    /append-only/
  );
  await assert.rejects(
    db.query(`DELETE FROM journal_postings WHERE entry_id = $1`, [entryId]),
    /append-only/
  );
});

test('entry guard allows provisional->settled, rejects settled->provisional', { skip }, async () => {
  const { postings } = core.postingsForBalanceChange({ userId, category: 'topup', spendableDelta: 200, earnDelta: 0 });
  const { entryId } = await db.withTransaction((c) =>
    ledger.postEntry(c, { userId, kind: 'topup', postings })
  );
  // forward transition is allowed
  await db.query(`UPDATE journal_entries SET status = 'settled', settled_at = now() WHERE id = $1`, [entryId]);
  // regression is rejected
  await assert.rejects(
    db.query(`UPDATE journal_entries SET status = 'provisional' WHERE id = $1`, [entryId]),
    /cannot regress/
  );
});

test('reverseEntry posts the negated entry and marks the original reversed', { skip }, async () => {
  const { postings } = core.postingsForBalanceChange({ userId, category: 'transfer', spendableDelta: -300, earnDelta: 0 });
  const orig = await db.withTransaction((c) =>
    ledger.postEntry(c, { userId, kind: 'send', postings })
  );
  const rev = await db.withTransaction((c) => ledger.reverseEntry(c, orig.entryId, 'test reversal'));

  const origRow = await db.query(`SELECT status FROM journal_entries WHERE id = $1`, [orig.entryId]);
  assert.equal(origRow.rows[0].status, 'reversed');

  const revSum = await db.query(
    `SELECT account_id, sum(amount) AS net FROM journal_postings WHERE entry_id = $1 GROUP BY account_id`,
    [rev.entryId]
  );
  const custLeg = revSum.rows.find((r) => r.account_id === core.custAccount(userId, 'spendable'));
  assert.equal(custLeg.net, '300'); // original -300 reversed to +300
});
