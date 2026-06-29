'use strict';

const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../auth');
const chain = require('../chain');

const router = express.Router();
router.use(requireAuth);

/* GET /api/account/me -> account snapshot for the logged-in user */
router.get('/me', async (req, res, next) => {
  try {
    const r = await query(
      `SELECT a.spendable_cents, a.earn_cents, a.card_frozen, a.card_last4,
              u.username, u.display_name
         FROM accounts a JOIN users u ON u.id = a.user_id
        WHERE a.user_id = $1`,
      [req.user.id]
    );
    if (r.rowCount === 0) return res.status(404).json({ error: 'Account not found' });
    const a = r.rows[0];
    res.json({
      user: { username: a.username, displayName: a.display_name },
      spendableCents: Number(a.spendable_cents),
      earnCents: Number(a.earn_cents),
      cardFrozen: a.card_frozen,
      cardLast4: a.card_last4,
    });
  } catch (err) {
    next(err);
  }
});

/* GET /api/account/transactions?limit=&before= -> paginated history */
router.get('/transactions', async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 25, 100);
    const before = req.query.before; // ISO timestamp cursor (optional)
    const params = [req.user.id, limit];
    let where = 'user_id = $1';
    if (before) {
      params.push(before);
      where += ` AND created_at < $${params.length}`;
    }
    const r = await query(
      `SELECT id, direction, counterparty, label, category, amount_cents, icon, created_at, tx_hash
         FROM transactions
        WHERE ${where}
        ORDER BY created_at DESC
        LIMIT $2`,
      params
    );
    res.json({
      transactions: r.rows.map((t) => ({
        id: t.id,
        direction: t.direction,
        counterparty: t.counterparty,
        label: t.label,
        category: t.category,
        amountCents: Number(t.amount_cents),
        icon: t.icon,
        createdAt: t.created_at,
        txHash: t.tx_hash || null,
        explorerUrl: t.tx_hash ? chain.explorerTxUrl(t.tx_hash) : null,
      })),
      nextCursor: r.rowCount === limit ? r.rows[r.rows.length - 1].created_at : null,
    });
  } catch (err) {
    next(err);
  }
});

/* POST /api/account/card/freeze { frozen: bool } */
router.post('/card/freeze', async (req, res, next) => {
  try {
    const frozen = !!req.body.frozen;
    const r = await query(
      `UPDATE accounts SET card_frozen = $1 WHERE user_id = $2 RETURNING card_frozen`,
      [frozen, req.user.id]
    );
    res.json({ cardFrozen: r.rows[0].card_frozen });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
