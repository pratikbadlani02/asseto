'use strict';

/*
 * Transaction policy engine (blueprint threat-model §4 / §7).  PURE decision
 * functions: every fact (destination state, recent sends, config) is supplied
 * by the caller; this module touches no DB, no clock, no I/O.
 *
 * The headline control is the NEW-DESTINATION TIME-DELAY: the first send to a
 * never-before-seen destination is HELD (and requires step-up), so a phished /
 * coerced withdrawal to a fresh address is cancellable.  Known destinations
 * (allowlisted, pre-existing, or seen long enough ago) pass instantly.
 *
 *   Decision = { decision: 'allow'|'hold'|'deny', reasons: string[],
 *                requiresStepUp: boolean, releaseAfter: { ms } | null }
 */

const DEFAULTS = Object.freeze({
  perTxCapBaseUnits: null,        // null => no cap
  velocityWindowMs: 86_400_000,   // 24h
  velocityCountCap: null,         // null => no cap
  velocitySumCapBaseUnits: null,  // null => no cap
  newDestinationHoldMs: 86_400_000, // 24h hold on brand-new destinations
});

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v));

/* A destination is "known" if allowlisted, pre-existing, or first seen >= hold ago. */
function isKnownDestination(destination, now, cfg) {
  if (!destination) return false;
  if (destination.allowlisted) return true;
  if (destination.preexisting) return true;
  if (destination.firstSeenAt == null) return false;
  return now - destination.firstSeenAt >= cfg.newDestinationHoldMs;
}

/* Per-transaction amount cap. Returns a reason string if breached, else null. */
function checkPerTxCap(amountBaseUnits, cfg) {
  if (cfg.perTxCapBaseUnits == null) return null;
  return big(amountBaseUnits) > big(cfg.perTxCapBaseUnits) ? 'PER_TX_CAP' : null;
}

/* Rolling-window velocity caps (count and/or summed amount). Returns reasons[]. */
function checkVelocity(amountBaseUnits, recentSends, now, cfg) {
  const reasons = [];
  const inWindow = (recentSends || []).filter((s) => now - s.at <= cfg.velocityWindowMs);
  if (cfg.velocityCountCap != null && inWindow.length + 1 > cfg.velocityCountCap) {
    reasons.push('VELOCITY_COUNT');
  }
  if (cfg.velocitySumCapBaseUnits != null) {
    const sum = inWindow.reduce((acc, s) => acc + big(s.amountBaseUnits), 0n);
    if (sum + big(amountBaseUnits) > big(cfg.velocitySumCapBaseUnits)) {
      reasons.push('VELOCITY_SUM');
    }
  }
  return reasons;
}

/*
 * ctx = { now, amountBaseUnits, destination, recentSends, config }
 * Severity order: deny > hold > allow.  A per-tx cap breach denies outright
 * (it wins even for a known destination); a new destination or a velocity
 * breach holds; otherwise allow.
 */
function evaluateSend(ctx) {
  const cfg = { ...DEFAULTS, ...(ctx.config || {}) };
  const now = ctx.now;
  const reasons = [];
  let requiresStepUp = false;
  let releaseAfter = null;

  // DENY — hard amount cap.
  const capReason = checkPerTxCap(ctx.amountBaseUnits, cfg);
  if (capReason) {
    return { decision: 'deny', reasons: [capReason], requiresStepUp: false, releaseAfter: null };
  }

  // HOLD — new destination.
  if (!isKnownDestination(ctx.destination, now, cfg)) {
    reasons.push('NEW_DESTINATION');
    requiresStepUp = true;
    releaseAfter = { ms: cfg.newDestinationHoldMs };
  } else if (ctx.destination && ctx.destination.allowlisted) {
    reasons.push('ALLOWLISTED');
  }

  // HOLD — velocity.
  const velocityReasons = checkVelocity(ctx.amountBaseUnits, ctx.recentSends, now, cfg);
  if (velocityReasons.length) {
    reasons.push(...velocityReasons);
    requiresStepUp = true;
  }

  const held = reasons.includes('NEW_DESTINATION') || velocityReasons.length > 0;
  if (held) {
    return { decision: 'hold', reasons, requiresStepUp, releaseAfter };
  }
  return { decision: 'allow', reasons, requiresStepUp: false, releaseAfter: null };
}

module.exports = { DEFAULTS, isKnownDestination, checkPerTxCap, checkVelocity, evaluateSend };
