'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { query, withTransaction } = require('../db');
const { signToken } = require('../auth');

const router = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const PIN_RE = /^[0-9]{4,6}$/;

/* POST /api/auth/register { username, displayName, pin } */
router.post('/register', async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const displayName = String(req.body.displayName || '').trim() || username;
    const pin = String(req.body.pin || '');

    if (!USERNAME_RE.test(username)) {
      return res
        .status(400)
        .json({ error: 'Username must be 3–24 letters, numbers, or underscores.' });
    }
    if (!PIN_RE.test(pin)) {
      return res.status(400).json({ error: 'PIN must be 4–6 digits.' });
    }

    const dupe = await query('SELECT 1 FROM users WHERE username = $1', [username]);
    if (dupe.rowCount > 0) {
      return res.status(409).json({ error: 'That username is taken.' });
    }

    const pinHash = await bcrypt.hash(pin, 10);

    const user = await withTransaction(async (c) => {
      const u = await c.query(
        `INSERT INTO users (username, display_name, pin_hash)
         VALUES ($1,$2,$3) RETURNING id, username, display_name`,
        [username, displayName.slice(0, 40), pinHash]
      );
      const row = u.rows[0];
      // New accounts start empty; users add money via the (simulated) on-ramp.
      await c.query(`INSERT INTO accounts (user_id) VALUES ($1)`, [row.id]);
      // Give new users a couple of starter recipients to make Send usable.
      // They are seeded by us, so they count as pre-existing/known destinations
      // and are exempt from the new-destination policy hold.
      await c.query(
        `INSERT INTO recipients (user_id, name, handle, preexisting, first_seen_at) VALUES
           ($1,'Maria Alvarez','@maria · Mexico City', TRUE, now()),
           ($1,'Wei Chen','@weichen · Singapore', TRUE, now())`,
        [row.id]
      );
      return row;
    });

    const token = signToken({
      id: user.id,
      username: user.username,
      display_name: user.display_name,
    });
    res.status(201).json({
      token,
      user: { id: user.id, username: user.username, displayName: user.display_name },
    });
  } catch (err) {
    next(err);
  }
});

/* POST /api/auth/login { username, pin } */
router.post('/login', async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const pin = String(req.body.pin || '');

    const result = await query(
      'SELECT id, username, display_name, pin_hash FROM users WHERE username = $1',
      [username]
    );
    if (result.rowCount === 0) {
      return res.status(401).json({ error: 'Wrong username or PIN.' });
    }
    const user = result.rows[0];
    const ok = await bcrypt.compare(pin, user.pin_hash);
    if (!ok) {
      return res.status(401).json({ error: 'Wrong username or PIN.' });
    }

    const token = signToken(user);
    res.json({
      token,
      user: { id: user.id, username: user.username, displayName: user.display_name },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
