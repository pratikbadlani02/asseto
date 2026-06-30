'use strict';

const { Pool } = require('pg');

/*
 * One shared connection pool for the whole app.
 *
 * Locally:  DATABASE_URL=postgres://meridian:meridian_dev@127.0.0.1:5432/meridian_db
 * On Render: DATABASE_URL is injected automatically from the linked Postgres
 *            instance, and requires SSL.
 */
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error(
    '[db] DATABASE_URL is not set. Copy .env.example to .env (local) ' +
      'or link a Postgres database in Render.'
  );
  process.exit(1);
}

// Render's managed Postgres requires SSL; local dev does not.
const needsSsl =
  process.env.PGSSL === 'true' ||
  /render\.com|\.onrender\.com|amazonaws\.com/.test(connectionString) ||
  (process.env.NODE_ENV === 'production' && process.env.PGSSL !== 'false');

const pool = new Pool({
  connectionString,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  max: parseInt(process.env.PG_POOL_MAX || '10', 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  // Ceiling on any single query so a pathological/hostile statement can't pin a
  // connection or stall a money op indefinitely. Well above normal query times.
  statement_timeout: parseInt(process.env.PG_STATEMENT_TIMEOUT_MS || '15000', 10),
});

pool.on('error', (err) => {
  console.error('[db] unexpected idle client error', err.message);
});

/** Run a parameterised query. */
async function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run a function inside a single transaction. The callback receives a
 * dedicated client; BEGIN/COMMIT/ROLLBACK are handled automatically.
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      /* ignore rollback errors */
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
