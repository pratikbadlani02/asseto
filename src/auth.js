'use strict';

const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'insecure-dev-secret';
const JWT_TTL = process.env.JWT_TTL || '30d';

// Fail closed: a money API must never run in production with a missing or
// well-known signing secret (forgeable session tokens). In dev/test we fall
// back to the dev secret, so the smoke suite and unit tests are unaffected.
if (
  process.env.NODE_ENV === 'production' &&
  (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'insecure-dev-secret')
) {
  throw new Error(
    '[auth] JWT_SECRET must be set to a strong, unique value in production — refusing to boot.'
  );
}

function signToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, name: user.display_name },
    JWT_SECRET,
    { expiresIn: JWT_TTL }
  );
}

/** Express middleware: requires a valid Bearer token, attaches req.user. */
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = { id: payload.sub, username: payload.username, name: payload.name };
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Session expired or invalid' });
  }
}

module.exports = { signToken, requireAuth, JWT_SECRET };
