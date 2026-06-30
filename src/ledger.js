'use strict';

/*
 * DB-backed double-entry writer.  Every function takes the CALLER's transaction
 * client (from db.withTransaction) and runs on it — never the pool — so the
 * journal write commits or rolls back atomically with the money op that owns
 * the transaction.  No BEGIN/COMMIT here.
 */

const core = require('./ledger-core');

/*
 * Insert one balanced journal entry plus its postings on `client`.
 * Validation (account ids + balanced-per-asset) happens BEFORE any INSERT, so a
 * malformed entry throws without writing partial rows; the throw propagates to
 * withTransaction's catch -> ROLLBACK.
 *
 *   entry = {
 *     userId?, kind, status='provisional', txId?, idemKey?, reversesId?, memo?,
 *     postings: [{ account_id, asset, amount: bigint }]   // signed, balanced
 *   }
 */
async function postEntry(client, entry) {
  const {
    userId = null,
    kind,
    status = 'provisional',
    txId = null,
    idemKey = null,
    reversesId = null,
    memo = null,
    postings,
  } = entry;

  if (!kind) throw new Error('postEntry: kind is required');
  core.assertBalanced(postings); // throws on imbalance / bad account / non-BigInt

  const head = await client.query(
    `INSERT INTO journal_entries (user_id, kind, status, tx_id, idem_key, reverses_id, memo)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [userId, kind, status, txId, idemKey, reversesId, memo]
  );
  const entryId = head.rows[0].id;

  for (const p of postings) {
    await client.query(
      `INSERT INTO journal_postings (entry_id, account_id, asset, amount)
       VALUES ($1,$2,$3,$4)`,
      // amount bound as a string so it survives as NUMERIC(78,0) — never a float.
      [entryId, p.account_id, p.asset, p.amount.toString()]
    );
  }
  return { entryId };
}

/*
 * Post the sign-flipped reversing entry for an existing entry and mark the
 * original `reversed`.  Corrections are reversing entries, never edits/deletes.
 */
async function reverseEntry(client, originalEntryId, memo = null) {
  const orig = await client.query(
    `SELECT user_id, kind FROM journal_entries WHERE id = $1`,
    [originalEntryId]
  );
  if (orig.rowCount === 0) throw new Error(`reverseEntry: entry ${originalEntryId} not found`);

  const ps = await client.query(
    `SELECT account_id, asset, amount FROM journal_postings WHERE entry_id = $1`,
    [originalEntryId]
  );
  const negated = core.negate(
    ps.rows.map((r) => ({ account_id: r.account_id, asset: r.asset, amount: BigInt(r.amount) }))
  );

  const result = await postEntry(client, {
    userId: orig.rows[0].user_id,
    kind: 'reversal',
    status: 'settled',
    reversesId: originalEntryId,
    memo: memo || `reversal of ${originalEntryId}`,
    postings: negated,
  });

  await client.query(
    `UPDATE journal_entries SET status = 'reversed', reversed_at = now() WHERE id = $1`,
    [originalEntryId]
  );
  return result;
}

module.exports = { postEntry, reverseEntry };
