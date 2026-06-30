# Phase 5 — Architecture Manifesto & Definitive Blueprint

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Status:** Definitive v1.0 — synthesis of Phases 1–4 after four self-critique cycles
**Companion docs:** [Architecture](01-architecture-cold-storage.md) ·
[Compliance](02-compliance-framework.md) · [PRD](03-product-prd.md) ·
[Threat Model](04-threat-model.md)

> ⚠️ Engineering blueprint, not legal advice. Launch is gated on sign-off from the partner
> bank's BSA Officer, a qualified custodian, and outside counsel.

---

## The 12 non-negotiable invariants

These are the load-bearing decisions that survived four critique cycles. Violate one and
the program is either insolvent, illegal, or insecure.

1. **The ledger is the source of truth** — not the chain, not the bank. Every value
   movement is a balanced double-entry posting first; chain/BaaS are reconciled consequences.
2. **Meridian never holds keys solely and never commingles fiat.** Keys → qualified
   custodian (MPC); fiat → FBO omnibus at Green Dot Bank. We are program manager only.
3. **Integer base units, never floats.** USD=cents, BTC=sats, ETH=wei, USDC=micro. Display
   is presentation; math is integer.
4. **Solvency is continuously proven.** `Σ customer liabilities (per asset) == on-chain
   holdings + in-flight`, reconciled hourly; drift → auto-freeze.
5. **Hot tier is minimal and circuit-broken.** 2–4% of AUC, allowlisted destinations,
   velocity caps, anomaly freeze, HSM-isolated signer.
6. **Policy changes need four-eyes + time-delay.** Owning the policy engine must not equal
   owning the funds.
7. **Every price is a manipulation-resistant aggregate** (multi-source median + TWAP) with a
   divergence circuit breaker. No single spot feed anywhere.
8. **New withdrawal destinations are time-delayed + out-of-band confirmed.** Phished theft
   must be cancellable. No SMS 2FA — passkeys/FIDO2 + device binding only.
9. **Sanctions screening is blocking and multi-sourced.** OFAC addresses + clustered
   indirect exposure; strict-liability posture; no single attribution provider.
10. **Instant UX is pre-funded, not on-chain-synchronous.** Meridian owns the float/timing
    risk and bounds it with limits + liquidity buffers + disclosed spread.
11. **Yield/credit products are securities-/lending-law gated.** Default to lowest-risk
    structures; transparent source-of-yield; nothing "guaranteed"; nothing ships before
    counsel + bank clearance.
12. **Minimize blast radius.** No bespoke smart contracts, no bridges in MVP; fail closed on
    money movement; least privilege + separation of duties everywhere.

---

## Definitive system diagram

```
 CLIENT  ─ passkey/FIDO2 · device binding · biometric · secure enclave
   │  mTLS · OAuth2(PKCE)+DPoP · request signing
 EDGE/BFF ─ WAF · gateway · rate limit · fail-closed on money moves
   │
 ┌─────────────────────── LEDGER (source of truth) ───────────────────────┐
 │ double-entry · multi-asset integer units · immutable journal           │
 │ provisional→settled→reversed · 6 solvency invariants (PRD L.4)          │
 └───┬───────────────────────────┬───────────────────────────────┬────────┘
     │ reconcile                  │ postings                      │ reconcile
 ┌───▼────────┐          ┌────────▼─────────┐            ┌────────▼─────────┐
 │ CORE BANK  │          │  CRYPTO SERVICES │            │ TREASURY/CUSTODY │
 │ Green Dot   │          │ pricing(agg+TWAP)│            │ MPC orchestrator │
 │ BaaS · FBO  │          │ exec · on/off-ramp│           │ HOT 2-4% (policy │
 │ cards · ACH │          │ quote-lock+spread │           │  engine+breaker) │
 │ KYC/CIP     │          │                  │            │ WARM 10-15%      │
 └────────────┘          └──────────────────┘            │ COLD 82-88%      │
     │                            │                       │ (multisig+HSM+   │
     │                            │                       │  timelock)       │
     └────────── COMPLIANCE PLANE (spans everything) ──────┴────────────────┘
        OFAC(addr+cluster) · TxMonitoring(structuring/peel/mixer) ·
        Travel Rule(Notabene/IVMS101) · geofence · case mgmt → SAR(via bank)
```

---

## MVP launch sequence (build order, reusing the existing Meridian codebase)

The current demo already has the hard part right (atomic, idempotent, integer-cents,
server-authoritative ledger). Enterprise build order:

1. **Generalize the ledger** to multi-asset integer base units + provisional/settled states
   + the 6 invariants as runtime assertions and tests. *(Foundation — everything depends on it.)*
2. **Integrate Green Dot BaaS** for real KYC/CIP, FBO accounts, cards, ACH.
3. **Integrate custody (Fireblocks)** + the tiered wallet model + policy engine with
   allowlist/velocity/circuit-breaker.
4. **Pricing service** (multi-source aggregate + TWAP + divergence breaker) and **quote-lock**.
5. **On/off-ramp** via pre-funding + async net settlement + reconciliation jobs + proof-of-reserves.
6. **Compliance plane**: OFAC address/cluster screening, Travel Rule, transaction monitoring,
   geofence, case management → SAR pipeline (bank files).
7. **Products**: F3 rewards card (interchange-funded, clawback) → F1 yield (Model A only,
   counsel-gated) → F2 credit lines (TWAP valuation, gradual liquidation).
8. **Security hardening**: passkeys/FIDO2, new-destination time-delay + out-of-band confirm,
   request signing, secrets in KMS/HSM, fail-closed.
9. **Pre-launch**: third-party security audit, penetration test, bug bounty, SOC 2 path,
   tabletop incident drills, regulator/bank readiness review.

---

## What I would still not ship without

- Signed-off **per-state licensing matrix** (compliance §5) driving the geofence.
- **Counsel clearance** on the yield product structure and lending disclosures.
- **Independent custody + app security audit** and a live bug bounty.
- A rehearsed **incident-response & key-compromise runbook** (including cold-tier recovery
  and the withdrawal-cancellation path).
- **Proof-of-reserves** running green for a sustained period in staging with real reconciliation.

---

## Honest limitations of this blueprint

- Thresholds (LTV %, tier ratios, fee bps, reporting amounts) are **design assumptions**,
  not tuned production values, and several track regulations that change — re-verify all.
- It assumes Green Dot BaaS and a qualified custodian will support the exact API surface
  described; real integrations will force revisions.
- Securities/MTL treatment is **jurisdiction- and structure-specific** and stated here at
  the level an engineer needs to design correctly — not at the level that replaces counsel.
- This is a launch-readiness *architecture*, not a guarantee of regulatory approval.

---

## Closing — the manifesto in one paragraph

A crypto bank is not a crypto app with a bank logo. It is a **double-entry ledger that
happens to settle across two regulated rails** — a sponsor bank for fiat and a qualified
custodian for keys — wrapped in a compliance plane that assumes strict liability and a
security posture that assumes the policy engine, the price feed, and the user's inbox are
all under attack. Meridian wins by being *provably solvent, demonstrably compliant, and
boringly hard to drain* — and by being honest, in the ledger and to the user, about where
the money is, what it costs, and what isn't guaranteed.
```
END OF BLUEPRINT — v1.0
```
