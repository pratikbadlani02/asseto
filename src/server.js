'use strict';

require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { pool } = require('./db');
const { migrate, seedDemo } = require('./migrate');

const authRoutes = require('./routes/auth');
const accountRoutes = require('./routes/account');
const moneyRoutes = require('./routes/money');
const recipientRoutes = require('./routes/recipients');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1); // Render runs behind a proxy

// --- security & parsing -----------------------------------------------------
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
      },
    },
  })
);
app.use(cors());
app.use(express.json({ limit: '64kb' }));
if (process.env.NODE_ENV !== 'test') app.use(morgan('tiny'));

// --- rate limiting ----------------------------------------------------------
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts, please wait a few minutes.' },
});
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

// --- health (for Render health checks) --------------------------------------
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'up', time: new Date().toISOString() });
  } catch (e) {
    res.status(503).json({ status: 'degraded', db: 'down' });
  }
});

// --- API routes -------------------------------------------------------------
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/account', apiLimiter, accountRoutes);
app.use('/api/money', apiLimiter, moneyRoutes);
app.use('/api/recipients', apiLimiter, recipientRoutes);

// --- static frontend --------------------------------------------------------
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));
// SPA fallback for any non-API GET.
app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// --- error handler ----------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(500).json({ error: 'Something went wrong on our end.' });
});

// --- boot -------------------------------------------------------------------
let server;

async function start() {
  // Run migrations on boot so a fresh Render deploy is self-provisioning.
  if (process.env.MIGRATE_ON_BOOT !== 'false') {
    await migrate();
    if (process.env.SEED_ON_BOOT === 'true') {
      await seedDemo().catch((e) => console.warn('[seed] skipped:', e.message));
    }
  }
  server = app.listen(PORT, () => {
    console.log(`[server] Meridian listening on :${PORT}`);
  });
}

// Graceful shutdown: on a redeploy/scale-down signal, stop accepting new
// connections, let in-flight money ops finish, then close the DB pool — instead
// of dropping requests and leaking connections. A hard timeout backstops a hang.
function shutdown(signal) {
  console.log(`[server] ${signal} received — shutting down gracefully`);
  const closeDb = () =>
    pool
      .end()
      .then(() => console.log('[server] db pool closed'))
      .catch((e) => console.warn('[server] pool close error:', e.message))
      .finally(() => process.exit(0));
  if (server) {
    server.close(() => {
      console.log('[server] http server closed');
      closeDb();
    });
    setTimeout(() => {
      console.warn('[server] graceful shutdown timed out — forcing exit');
      process.exit(1);
    }, 10000).unref();
  } else {
    closeDb();
  }
}

if (require.main === module) {
  ['SIGTERM', 'SIGINT'].forEach((sig) => process.on(sig, () => shutdown(sig)));
  start().catch((err) => {
    console.error('[server] failed to start:', err.message);
    process.exit(1);
  });
}

module.exports = app;
