'use strict';

const express = require('express');
const { query, withTransaction } = require('../db');
const { requireAuth } = require('../auth');
const chain = require('../chain');
const ledger = require('../ledger');
const core = require('../ledger-core');
const hooks = require('../invariants-hooks');
const policy = require('../policy');
const screening = require('../screening');

const router = express.Router();
router.use(requireAuth);

const MAX_CENTS = 100000000; // $1,000,000 safety ceiling per transaction
// Transaction-policy engine and OFAC screening are opt-in (like chain.js):
// default OFF so the baseline behaviour — and the smoke contract — is
// byte-for-byte unchanged.
const POLICY_ENABLED = process.env.POLICY_ENABLED === 'true';
const SCREENING_ENABLED = process.env.SCREENING_ENABLED === 'true';

function parseCents(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_CENTS) return null;
  return n;
}

/*
 * Lock the account row, run `mutate(client, account)` which returns
 * { fields, tx } where `fields` is a partial accounts update and `tx` is the
 * transaction row to insert. Honors the Idempotency-Key header so a retried
 * request never moves money twice.
 */
async function runMoneyOp(req, res, next, mutate, postCommit) {
  const idemKey = req.headers['idempotency-key'] || null;
  try {
    const out = await withTransaction(async (c) => {
      // Replay protection: claim the idempotency key first.
      if (idemKey) {
        const claim = await c.query(
          `INSERT INTO idempotency_keys (user_id, key) VALUES ($1,$2)
           ON CONFLICT (user_id, key) DO NOTHING RETURNING key`,
          [req.user.id, idemKey]
        );
        if (claim.rowCount === 0) {
          // Already processed — return current state without mutating.
          const cur = await c.query(
            `SELECT spendable_cents, earn_cents FROM accounts WHERE user_id = $1`,
            [req.user.id]
          );
          return { replay: true, account: cur.rows[0], tx: null };
        }
      }

      const acctRes = await c.query(
        `SELECT spendable_cents, earn_cents, card_frozen
           FROM accounts WHERE user_id = $1 FOR UPDATE`,
        [req.user.id]
      );
      if (acctRes.rowCount === 0) {
        const e = new Error('Account not found');
        e.status = 404;
        throw e;
      }
      const account = acctRes.rows[0];

      const { fields, tx, error } = await mutate(account);
      if (error) {
        const e = new Error(error);
        e.status = 400;
        throw e;
      }

      const setClauses = Object.keys(fields).map((k, i) => `${k} = $${i + 2}`);
      const values = Object.values(fields);
      const updated = await c.query(
        `UPDATE accounts SET ${setClauses.join(', ')}
          WHERE user_id = $1
        RETURNING spendable_cents, earn_cents`,
        [req.user.id, ...values]
      );

      let txRow = null;
      if (tx) {
        const ins = await c.query(
          `INSERT INTO transactions
             (user_id, direction, counterparty, label, category, amount_cents, icon)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           RETURNING id, direction, counterparty, label, category, amount_cents, icon, created_at`,
          [req.user.id, tx.direction, tx.counterparty, tx.label, tx.category, tx.amountCents, tx.icon]
        );
        txRow = ins.rows[0];
        if (idemKey) {
          await c.query(`UPDATE idempotency_keys SET tx_id = $1 WHERE user_id = $2 AND key = $3`, [
            txRow.id,
            req.user.id,
            idemKey,
          ]);
        }

        // Mirror the balance change as a balanced double-entry journal entry in
        // the SAME transaction. The journal is the immutable source of truth;
        // accounts.* remains the fast read model (its values are what we
        // return). A throw here propagates to withTransaction -> ROLLBACK, so
        // the journal entry, the accounts UPDATE and the transactions INSERT
        // all commit or all vanish together. This only runs on the non-replay
        // path: a replayed idempotent request returned earlier and never gets
        // here, so it can never write a second entry.
        const spendableDelta =
          fields.spendable_cents !== undefined
            ? Number(fields.spendable_cents) - Number(account.spendable_cents)
            : 0;
        const earnDelta =
          fields.earn_cents !== undefined
            ? Number(fields.earn_cents) - Number(account.earn_cents)
            : 0;
        const { kind, postings } = core.postingsForBalanceChange({
          userId: req.user.id,
          category: txRow.category,
          spendableDelta,
          earnDelta,
        });
        if (postings.length) {
          const newSpendable =
            fields.spendable_cents !== undefined
              ? Number(fields.spendable_cents)
              : Number(account.spendable_cents);
          const newEarn =
            fields.earn_cents !== undefined ? Number(fields.earn_cents) : Number(account.earn_cents);
          hooks.assertWriteTime(
            postings,
            [
              { accountId: core.custAccount(req.user.id, 'spendable'), balance: BigInt(newSpendable) },
              { accountId: core.custAccount(req.user.id, 'earn'), balance: BigInt(newEarn) },
            ],
            { kind }
          );
          await ledger.postEntry(c, {
            userId: req.user.id,
            kind,
            status: 'provisional',
            txId: txRow.id,
            idemKey,
            postings,
          });
        }
      }
      return { replay: false, account: updated.rows[0], tx: txRow };
    });

    const response = {
      replay: !!out.replay,
      spendableCents: Number(out.account.spendable_cents),
      earnCents: Number(out.account.earn_cents),
      transaction: out.tx
        ? {
            id: out.tx.id,
            direction: out.tx.direction,
            counterparty: out.tx.counterparty,
            label: out.tx.label,
            category: out.tx.category,
            amountCents: Number(out.tx.amount_cents),
            icon: out.tx.icon,
            createdAt: out.tx.created_at,
          }
        : null,
    };

    // Settle on-chain AFTER the ledger has committed. On-chain transfers are
    // slow and irreversible, so we never hold the DB transaction open across
    // the network call. A failure here is non-fatal: the ledger entry stands,
    // just without a hash, and the UI shows it as a normal (off-chain) send.
    if (postCommit && out.tx && !out.replay) {
      try {
        const extra = await postCommit(out.tx);
        if (extra) Object.assign(response.transaction, extra);
      } catch (e) {
        console.warn('[chain] settlement skipped:', e.message);
        response.chainError = 'On-chain settlement failed; recorded off-chain.';
      }
    }

    res.json(response);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
}

/* POST /api/money/send { recipientName, recipientIcon, amountCents } */
router.post('/send', async (req, res, next) => {
  const cents = parseCents(req.body.amountCents);
  const name = String(req.body.recipientName || '').trim().slice(0, 60) || 'Recipient';
  const icon = String(req.body.recipientIcon || '').slice(0, 4) || name[0].toUpperCase();
  if (!cents) return res.status(400).json({ error: 'Enter a valid amount.' });

  // Opt-in OFAC sanctions screening (compliance §3): strict-liability, so it
  // runs FIRST and BLOCKS a sanctioned destination outright. Default-off; only
  // screens when a recipient has an on-chain address, so it never touches the
  // smoke path (which sends to address-less seeded recipients off-chain).
  if (SCREENING_ENABLED) {
    try {
      const addrRes = await query(
        `SELECT onchain_address FROM recipients WHERE user_id = $1 AND name = $2
           ORDER BY created_at ASC LIMIT 1`,
        [req.user.id, name]
      );
      const onchain = addrRes.rows[0] && addrRes.rows[0].onchain_address;
      if (onchain) {
        const verdict = screening.screenAddress({ address: onchain });
        if (verdict.decision === 'block') {
          return res.status(403).json({ error: 'This destination is sanctioned and cannot be paid.', screening: verdict });
        }
        if (verdict.decision === 'review') {
          return res.status(202).json({ status: 'under_review', screening: verdict });
        }
      }
    } catch (e) {
      return next(e);
    }
  }

  // Opt-in transaction-policy gate (threat-model §4): runs BEFORE the money op,
  // outside any DB transaction, so it never touches the idempotency claim or
  // the rollback path. Default-off, and with no caps configured only the
  // new-destination hold can fire — and seeded/known recipients are exempt, so
  // the smoke contract is preserved even when POLICY_ENABLED=true.
  if (POLICY_ENABLED) {
    try {
      const destRes = await query(
        `SELECT allowlisted, preexisting,
                (EXTRACT(EPOCH FROM first_seen_at) * 1000)::bigint AS first_seen_ms
           FROM recipients WHERE user_id = $1 AND name = $2
           ORDER BY created_at ASC LIMIT 1`,
        [req.user.id, name]
      );
      const recentRes = await query(
        `SELECT amount_cents,
                (EXTRACT(EPOCH FROM created_at) * 1000)::bigint AS at_ms
           FROM transactions
          WHERE user_id = $1 AND direction = 'out' AND category = 'transfer'
            AND created_at > now() - interval '24 hours'`,
        [req.user.id]
      );
      const dest = destRes.rows[0];
      const decision = policy.evaluateSend({
        now: Date.now(),
        amountBaseUnits: cents,
        destination: dest
          ? {
              allowlisted: dest.allowlisted,
              preexisting: dest.preexisting,
              firstSeenAt: dest.first_seen_ms == null ? null : Number(dest.first_seen_ms),
            }
          : { allowlisted: false, preexisting: false, firstSeenAt: null },
        recentSends: recentRes.rows.map((r) => ({
          amountBaseUnits: Number(r.amount_cents),
          at: Number(r.at_ms),
        })),
        config: {
          perTxCapBaseUnits: Number(process.env.POLICY_PER_TX_CAP_CENTS || 0) || null,
          velocitySumCapBaseUnits: Number(process.env.POLICY_VELOCITY_SUM_CENTS || 0) || null,
          velocityCountCap: Number(process.env.POLICY_VELOCITY_COUNT || 0) || null,
        },
      });
      if (decision.decision === 'deny') {
        return res.status(403).json({ error: 'This transfer is not permitted.', policy: decision });
      }
      if (decision.decision === 'hold') {
        return res.status(202).json({ status: 'held', policy: decision });
      }
    } catch (e) {
      return next(e);
    }
  }

  runMoneyOp(
    req,
    res,
    next,
    (account) => {
      if (Number(account.spendable_cents) < cents) {
        return { error: 'That exceeds your balance.' };
      }
      return {
        fields: { spendable_cents: Number(account.spendable_cents) - cents },
        tx: { direction: 'out', counterparty: name, label: 'Sent', category: 'transfer', amountCents: cents, icon },
      };
    },
    // Mirror the send as a real USDC transfer on Base Sepolia (when enabled).
    async (txRow) => {
      if (!chain.isEnabled()) return null;
      const r = await query(
        `SELECT onchain_address FROM recipients
          WHERE user_id = $1 AND name = $2
          ORDER BY created_at ASC LIMIT 1`,
        [req.user.id, name]
      );
      const settled = await chain.sendUsdc(r.rows[0] ? r.rows[0].onchain_address : null, cents);
      if (settled && settled.txHash) {
        await query(`UPDATE transactions SET tx_hash = $1 WHERE id = $2`, [settled.txHash, txRow.id]);
        return { txHash: settled.txHash, explorerUrl: settled.explorerUrl };
      }
      return null;
    }
  );
});

/* POST /api/money/add { amountCents } — simulated fiat on-ramp */
router.post('/add', (req, res, next) => {
  const cents = parseCents(req.body.amountCents);
  if (!cents) return res.status(400).json({ error: 'Enter a valid amount.' });

  runMoneyOp(req, res, next, (account) => ({
    fields: { spendable_cents: Number(account.spendable_cents) + cents },
    tx: { direction: 'in', counterparty: 'Added money', label: 'Top-up', category: 'topup', amountCents: cents, icon: '↓' },
  }));
});

/* POST /api/money/earn { direction: 'in'|'out', amountCents } */
router.post('/earn', (req, res, next) => {
  const cents = parseCents(req.body.amountCents);
  const dir = req.body.direction === 'out' ? 'out' : 'in';
  if (!cents) return res.status(400).json({ error: 'Enter a valid amount.' });

  runMoneyOp(req, res, next, (account) => {
    const spend = Number(account.spendable_cents);
    const earn = Number(account.earn_cents);
    if (dir === 'in') {
      if (spend < cents) return { error: 'That exceeds your balance.' };
      return {
        fields: { spendable_cents: spend - cents, earn_cents: earn + cents },
        tx: { direction: 'out', counterparty: 'Moved to T-Bill Fund', label: 'Earn', category: 'earn', amountCents: cents, icon: '↗' },
      };
    }
    if (earn < cents) return { error: 'That exceeds your Earn balance.' };
    return {
      fields: { spendable_cents: spend + cents, earn_cents: earn - cents },
      tx: { direction: 'in', counterparty: 'Withdrew from Fund', label: 'Earn', category: 'earn', amountCents: cents, icon: '↙' },
    };
  });
});

module.exports = router;
