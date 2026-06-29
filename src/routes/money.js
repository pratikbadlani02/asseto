'use strict';

const express = require('express');
const { query, withTransaction } = require('../db');
const { requireAuth } = require('../auth');
const chain = require('../chain');

const router = express.Router();
router.use(requireAuth);

const MAX_CENTS = 100000000; // $1,000,000 safety ceiling per transaction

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
router.post('/send', (req, res, next) => {
  const cents = parseCents(req.body.amountCents);
  const name = String(req.body.recipientName || '').trim().slice(0, 60) || 'Recipient';
  const icon = String(req.body.recipientIcon || '').slice(0, 4) || name[0].toUpperCase();
  if (!cents) return res.status(400).json({ error: 'Enter a valid amount.' });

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
