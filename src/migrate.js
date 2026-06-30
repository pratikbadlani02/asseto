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

-- ============================================================
-- Double-entry journal (additive, append-only). Runs PARALLEL to the legacy
-- accounts.* fast read model — it never replaces it. Money is stored as a
-- signed integer number of base units (NUMERIC(78,0) holds a uint256), so no
-- floats and no precision loss for any asset from cents to wei.
-- ============================================================

CREATE TABLE IF NOT EXISTS journal_entries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID REFERENCES users(id) ON DELETE RESTRICT,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'provisional'
                 CHECK (status IN ('provisional','settled','reversed')),
  tx_id        UUID REFERENCES transactions(id) ON DELETE SET NULL,
  idem_key     TEXT,
  reverses_id  UUID REFERENCES journal_entries(id),
  memo         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at   TIMESTAMPTZ,
  reversed_at  TIMESTAMPTZ
);

-- One idempotent entry per (user, idempotency-key): a replayed money op can
-- never create a second journal entry even if app logic regresses.
CREATE UNIQUE INDEX IF NOT EXISTS uq_journal_entries_idem
  ON journal_entries(user_id, idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_user_time
  ON journal_entries(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_status
  ON journal_entries(status) WHERE status = 'provisional';
CREATE INDEX IF NOT EXISTS idx_journal_entries_tx ON journal_entries(tx_id);

CREATE TABLE IF NOT EXISTS journal_postings (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id    UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  account_id  TEXT NOT NULL,
  asset       TEXT NOT NULL,
  amount      NUMERIC(78,0) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_postings_entry   ON journal_postings(entry_id);
CREATE INDEX IF NOT EXISTS idx_postings_account ON journal_postings(account_id, asset, created_at DESC);

-- Append-only enforcement: postings are immutable once written.
CREATE OR REPLACE FUNCTION journal_postings_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'journal_postings is append-only';
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_postings_no_update ON journal_postings;
CREATE TRIGGER trg_postings_no_update
  BEFORE UPDATE OR DELETE ON journal_postings
  FOR EACH ROW EXECUTE FUNCTION journal_postings_immutable();

-- Entry header is append-only except a FORWARD status lifecycle
-- (provisional -> settled -> reversed). Corrections are reversing entries.
CREATE OR REPLACE FUNCTION journal_entries_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'journal_entries is append-only'; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.kind <> OLD.kind OR NEW.created_at <> OLD.created_at
     OR NEW.reverses_id IS DISTINCT FROM OLD.reverses_id THEN
    RAISE EXCEPTION 'journal_entries: only status lifecycle columns are mutable';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'journal_entries: reversed is terminal';
  END IF;
  IF OLD.status = 'settled' AND NEW.status = 'provisional' THEN
    RAISE EXCEPTION 'journal_entries: cannot regress settled->provisional';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_entries_guard ON journal_entries;
CREATE TRIGGER trg_entries_guard
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entries_guard();

-- Deferred balance backstop: per (entry, asset) postings must net to zero at
-- COMMIT. This is the DB-level guarantee behind invariant L4.1, independent of
-- the application-layer assertBalanced() check.
CREATE OR REPLACE FUNCTION journal_entry_balances() RETURNS trigger AS $$
DECLARE bad INT;
BEGIN
  SELECT count(*) INTO bad FROM (
    SELECT asset FROM journal_postings WHERE entry_id = NEW.entry_id
    GROUP BY asset HAVING sum(amount) <> 0
  ) t;
  IF bad > 0 THEN
    RAISE EXCEPTION 'journal entry % does not balance to zero per asset', NEW.entry_id;
  END IF;
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_postings_balanced ON journal_postings;
CREATE CONSTRAINT TRIGGER trg_postings_balanced
  AFTER INSERT ON journal_postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_balances();

-- Transaction-policy state on the existing recipients table (additive).
ALTER TABLE recipients ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ;
ALTER TABLE recipients ADD COLUMN IF NOT EXISTS allowlisted   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE recipients ADD COLUMN IF NOT EXISTS preexisting   BOOLEAN NOT NULL DEFAULT FALSE;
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
  // Mark recipients that predate the policy columns as pre-existing/known, so
  // the new-destination hold never retroactively freezes a known counterparty.
  // Only touches rows with a NULL first_seen_at, so it's safe to re-run.
  await query(
    `UPDATE recipients
        SET preexisting = TRUE, first_seen_at = COALESCE(first_seen_at, created_at)
      WHERE first_seen_at IS NULL`
  );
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
        `INSERT INTO recipients (user_id, name, handle, onchain_address, preexisting, first_seen_at)
         VALUES ($1,$2,$3,$4, TRUE, now())`,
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
