'use strict';

/*
 * OFAC sanctions screening for crypto addresses (compliance framework §3).
 * PURE decision logic: the caller supplies the address and (optionally) a
 * chain-analytics exposure report; this module decides allow / review / block.
 * No DB, no network — mirrors the structure of the reviewed-clean policy.js.
 *
 * Sanctions are STRICT LIABILITY, so a direct hit BLOCKS, and material indirect
 * exposure to a sanctioned cluster blocks or holds for review depending on the
 * traced percentage.
 *
 * The built-in list below is a small, PUBLIC sample of OFAC SDN-listed addresses
 * (e.g. Tornado Cash) for demonstration ONLY. A real deployment ingests the live
 * OFAC SDN list plus a commercial attribution feed (Chainalysis/TRM/Elliptic)
 * and refreshes continuously — see docs/02-compliance-framework.md §3.
 */

// Publicly known OFAC SDN-listed addresses (sample, non-exhaustive), lowercased.
const SAMPLE_OFAC_ADDRESSES = new Set([
  '0x8589427373d6d84e98730d7795d8f6f8731fda16', // Tornado.Cash Donation
  '0x722122df12d4e14e13ac3b6895a86e84145b6967', // Tornado.Cash router
  '0xdd4c48c0b24039969fc16d1cdf626eab821d3384', // Tornado.Cash
]);

function normalize(addr) {
  return typeof addr === 'string' ? addr.trim().toLowerCase() : '';
}

function isSanctioned(addr, denylist = SAMPLE_OFAC_ADDRESSES) {
  const set = denylist instanceof Set ? denylist : new Set([...denylist].map(normalize));
  return set.has(normalize(addr));
}

/*
 * input = {
 *   address,                       // destination crypto address
 *   denylist?,                     // Set/array of sanctioned addresses (defaults to sample)
 *   exposure?: {                   // optional chain-analytics report
 *     directHit?: boolean,         // address itself is in a sanctioned cluster
 *     sanctionedExposurePct?: number, // % of funds traceable to a sanctioned source
 *   }
 * }
 * cfg = { blockExposurePct = 50, reviewExposurePct = 10 }
 * returns { decision: 'allow'|'review'|'block', reasons: string[], matched?, pct? }
 */
function screenAddress(input, cfg = {}) {
  const addr = normalize(input.address);
  if (!addr) return { decision: 'review', reasons: ['NO_ADDRESS'] };

  if (isSanctioned(addr, input.denylist || SAMPLE_OFAC_ADDRESSES)) {
    return { decision: 'block', reasons: ['OFAC_DIRECT_HIT'], matched: addr };
  }

  const exp = input.exposure;
  if (exp) {
    if (exp.directHit) return { decision: 'block', reasons: ['OFAC_CLUSTER_HIT'], matched: addr };
    const pct = Number(exp.sanctionedExposurePct || 0);
    const blockPct = Number(cfg.blockExposurePct != null ? cfg.blockExposurePct : 50);
    const reviewPct = Number(cfg.reviewExposurePct != null ? cfg.reviewExposurePct : 10);
    if (pct >= blockPct) return { decision: 'block', reasons: ['OFAC_INDIRECT_EXPOSURE'], pct };
    if (pct >= reviewPct) return { decision: 'review', reasons: ['OFAC_EXPOSURE_REVIEW'], pct };
  }

  return { decision: 'allow', reasons: [] };
}

module.exports = { SAMPLE_OFAC_ADDRESSES, normalize, isSanctioned, screenAddress };
