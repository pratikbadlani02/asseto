'use strict';

require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool, query, withTransaction } = require('./db');

/*
 * Idempotent schema. Safe to run on every deploy/boot (CREATE ... IF NOT EXISTS).
 * Money is stored as integer cents (BIGINT) — never floats — to avoid rounding
 * errors. The application layer formats cents into dollars for display.
 */
const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username      TEXT UNIQUE NOT NULL,
  display_name  TEXT NOT NULL,
  pin_hash      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  spendable_cents BIGINT NOT NULL DEFAULT 0 CHECK (spendable_cents >= 0),
  earn_cents      BIGINT NOT NULL DEFAULT 0 CHECK (earn_cents >= 0),
  card_frozen     BOOLEAN NOT NULL DEFAULT FALSE,
  card_last4      TEXT NOT NULL DEFAULT '4291',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recipients (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  handle      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recipients_user ON recipients(user_id);

-- On-chain destination for a recipient (Base Sepolia). NULL falls back to the
-- configured demo sink. Added via ALTER so existing deployments upgrade cleanly.
ALTER TABLE recipients ADD COLUMN IF NOT EXISTS onchain_address TEXT;

CREATE TABLE IF NOT EXISTS transactions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direction     TEXT NOT NULL CHECK (direction IN ('in','out')),
  counterparty  TEXT NOT NULL,
  label         TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'transfer',
  amount_cents  BIGINT NOT NULL CHECK (amount_cents > 0),
  icon          TEXT NOT NULL DEFAULT '↔',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tx_user_time ON transactions(user_id, created_at DESC);

-- On-chain settlement hash for a transaction, when it was mirrored to a chain.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS tx_hash TEXT;

-- Idempotency keys make money-moving requests safe to retry (double-tap, network
-- retry) without double-spending. Scoped per user so one user's key can never
-- collide with or shadow another's.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  tx_id       UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
`;

// Distinct, valid testnet destinations so the demo recipients map to different
// on-chain addresses. These are throwaway/burn-style addresses — fine for a
// Base Sepolia demo; override per-recipient via POST /api/recipients.
const DEMO_RECIPIENT_ADDRS = {
  'Maria Alvarez': '0x0000000000000000000000000000000000000a71',
  'Wei Chen': '0x0000000000000000000000000000000000000b72',
  'James Okafor': '0x000000000000000000000000000000000000dEaD',
};

async function migrate() {
  await query(SCHEMA);
  // Backfill on-chain addresses for the known demo recipients that predate the
  // column. Only touches rows that are still NULL, so it's safe to re-run.
  for (const [name, addr] of Object.entries(DEMO_RECIPIENT_ADDRS)) {
    await query(
      `UPDATE recipients SET onchain_address = $1
        WHERE name = $2 AND onchain_address IS NULL`,
      [addr, name]
    );
  }
  console.log('[migrate] schema ensured');
}

/*
 * Seed a demo user (idempotent). PIN: 1234. Username: pratik.
 * Gives a freshly-deployed instance something to log into immediately.
 */
async function seedDemo() {
  const existing = await query('SELECT id FROM users WHERE username = $1', ['pratik']);
  if (existing.rowCount > 0) {
    console.log('[seed] demo user already exists, skipping');
    return;
  }

  await withTransaction(async (c) => {
    const pinHash = await bcrypt.hash('1234', 10);
    const u = await c.query(
      `INSERT INTO users (username, display_name, pin_hash)
       VALUES ($1,$2,$3) RETURNING id`,
      ['pratik', 'Pratik', pinHash]
    );
    const userId = u.rows[0].id;

    await c.query(
      `INSERT INTO accounts (user_id, spendable_cents, earn_cents)
       VALUES ($1,$2,$3)`,
      [userId, 482050, 125000] // $4,820.50 spendable, $1,250.00 in Earn
    );

    const recips = [
      ['Maria Alvarez', '@maria · Mexico City'],
      ['Wei Chen', '@weichen · Singapore'],
      ['James Okafor', '@jokafor · Lagos'],
    ];
    for (const [name, handle] of recips) {
      await c.query(
        `INSERT INTO recipients (user_id, name, handle, onchain_address) VALUES ($1,$2,$3,$4)`,
        [userId, name, handle, DEMO_RECIPIENT_ADDRS[name] || null]
      );
    }

    const seedTx = [
      ['in', 'Maria Alvarez', 'Received', 'transfer', 5000, 'M'],
      ['out', 'Blue Bottle', 'Card', 'card', 420, '☕'],
      ['out', 'Rent — J. Okafor', 'Sent', 'transfer', 150000, '🏠'],
      ['in', 'Added money', 'Top-up', 'topup', 200000, '↓'],
    ];
    // Insert oldest-first so created_at ordering looks natural.
    for (let i = seedTx.length - 1; i >= 0; i--) {
      const [dir, cp, label, cat, cents, icon] = seedTx[i];
      await c.query(
        `INSERT INTO transactions (user_id, direction, counterparty, label, category, amount_cents, icon)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [userId, dir, cp, label, cat, cents, icon]
      );
    }
  });
  console.log('[seed] demo user "pratik" created (PIN 1234)');
}

async function main() {
  try {
    await migrate();
    if (process.argv.includes('--seed') || process.env.SEED_ON_MIGRATE === 'true') {
      await seedDemo();
    }
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('[migrate] failed:', err.message);
    process.exit(1);
  }
}

// Allow `require()` (server boot) and direct CLI execution.
if (require.main === module) {
  main();
}

module.exports = { migrate, seedDemo };
