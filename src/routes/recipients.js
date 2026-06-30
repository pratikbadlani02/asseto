'use strict';

const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

/* GET /api/recipients */
router.get('/', async (req, res, next) => {
  try {
    const r = await query(
      `SELECT id, name, handle FROM recipients WHERE user_id = $1 ORDER BY created_at ASC`,
      [req.user.id]
    );
    res.json({ recipients: r.rows });
  } catch (err) {
    next(err);
  }
});

/* POST /api/recipients { name, handle } */
router.post('/', async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 60);
    const handle = String(req.body.handle || '').trim().slice(0, 80) || 'New recipient';
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    // User-created recipients are NOT pre-existing: stamp first_seen_at so the
    // new-destination policy hold (when enabled) starts its clock from now.
    const r = await query(
      `INSERT INTO recipients (user_id, name, handle, first_seen_at, preexisting)
       VALUES ($1,$2,$3, now(), FALSE)
       RETURNING id, name, handle`,
      [req.user.id, name, handle]
    );
    res.status(201).json({ recipient: r.rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
