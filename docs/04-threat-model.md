# Phase 4 — Attack-Vector Analysis & Architecture Refinement

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Status:** Iterated (v2 — adversarial pass on Phases 1–3)
**Method:** STRIDE + attack trees, attacker-economic framing ("is the attack worth more
than it costs?"), then fold mitigations back into the architecture.

> This is a **defensive** threat model of our own system, for hardening. It assumes an
> authorized internal security exercise.

---

## 0. Crown jewels (what an attacker actually wants)
1. **Customer crypto** (hot-tier funds; cold-tier reserve).
2. **The custody policy engine** (if you own the policy, you own the funds).
3. **Customer fiat** (FBO omnibus) and **PII/KYC data**.
4. **The pricing/quote oracle** (manipulate it → mint value from nothing).
5. **The ledger** (forge a posting → fabricate a balance).

Everything below maps a threat to a crown jewel, rates it, and states the control.

---

## 1. Custody & key-compromise (highest severity)

| Threat | Vector | Likelihood × Impact | Control (refined) |
|---|---|---|---|
| Hot-wallet drain | Compromise of the auto-signing policy engine / its credentials → mass outbound | Med × Critical | **Defense-in-depth on the policy engine**: signed, allowlisted destination addresses only; per-tx + rolling-window + daily velocity caps; **anomaly circuit breaker** (Phase 1 §3.3) that freezes auto-signing on Nσ outflow; HSM-isolated signer; no single human can change policy (four-eyes + time-delay on policy edits) |
| Cold-tier theft | Collusion / coercion of signers | Low × Critical | Geographically + organizationally sharded m-of-n; **time-locked** withdrawals (cancellable during delay); out-of-band confirmation; duress codes; no single jurisdiction can complete a withdrawal |
| MPC key-share exfiltration | Endpoint compromise of a share holder | Med × Critical | Shares in HSM/secure enclave, never in app memory; share rotation; threshold > any single environment; quorum across distinct trust domains |
| Insider (engineer/treasury) | Privileged access abuse | Med × High | Least privilege; just-in-time access with approval; **separation of duties** (whoever builds the policy can't approve withdrawals); immutable audit; behavioral monitoring on privileged actions |

**Key refinement to Phase 1:** the auto-signing hot tier was the implicit single point of
catastrophic failure. It is now wrapped in: allowlist + caps + velocity circuit breaker +
HSM isolation + four-eyes/time-delay on *policy changes themselves*. The policy engine is
treated as a crown jewel, not infrastructure.

---

## 2. Oracle / price manipulation

| Threat | Vector | Rating | Control |
|---|---|---|---|
| Borrow against inflated collateral | Pump a thin market / manipulate a single feed to raise collateral value, max-draw the credit line, walk away | Med × High | **Multi-source median + TWAP** (PRD F2.5); reject if sources diverge > threshold (circuit breaker → pause new draws); conservative LTV adds margin; per-asset liquidity floors before an asset is collateral-eligible |
| Cheap liquidation / spread theft | Manipulate quote feed at conversion/liquidation moment | Med × Med | Same multi-source defense; liquidations are gradual; quotes from multiple LPs, outlier rejection; max staleness on any feed |
| Quote-lock arbitrage | Exploit the ~10s quote TTL during a fast move | Med × Low-Med | Short TTL; volatility buffer in spread (L.3); cancel/requote on feed divergence mid-window; per-user quote-rate limits |

**Refinement:** every place Phases 1 & 3 said "price," it now means *manipulation-resistant
aggregate*, never a single spot feed, with a divergence circuit breaker.

---

## 3. Application / API compromise

| Threat | Vector | Rating | Control |
|---|---|---|---|
| API key / secret theft | Leaked LP/custody API keys | Med × Critical | Secrets in HSM/KMS, short-lived, scoped; **request signing (HMAC + nonce + timestamp)** on custody/LP calls (Phase 1 §2.3); IP allowlist; per-key caps so a stolen key still can't drain |
| Idempotency / replay abuse | Replay money-moving requests | Med × Med | Existing `Idempotency-Key` + nonce + timestamp window + server-side state; replays return original result, never re-move funds |
| Broken authz / IDOR | Access another user's account via object-id tampering | Med × High | Authorization checked server-side per object (never trust client); ledger enforces ownership; automated authz tests |
| Injection / logic abuse | Manipulate amount/precision/negative values | Med × High | Integer-only money math (no floats), server-side validation (extends existing), property-based tests on the ledger (no path produces a negative or unbalanced posting) |
| DDoS / resource exhaustion | Overwhelm edge | Med × Med | WAF, rate limiting (existing `express-rate-limit` → enterprise tier), autoscale, graceful degradation that **fails closed on money movement** |

---

## 4. Customer-facing fraud (the most *common* loss vector)

| Threat | Vector | Rating | Control |
|---|---|---|---|
| Phishing / approval-drain | Trick user into approving a malicious withdrawal or revealing creds | **High** × High | Withdrawal allowlists with a **time-delay on new addresses** (a phished withdrawal to a fresh address is cancellable); step-up auth + out-of-band confirm on first send to a new address; in-app anti-phishing education; no support agent can ever ask for/seed phrases or PINs |
| SIM-swap / account takeover | Hijack SMS 2FA → reset → drain | **High** × High | **No SMS as primary 2FA** — app-based passkeys/FIDO2/biometric; device binding; high-risk action requires the bound device; new-device cooldown + withdrawal freeze |
| Authorized push-payment scams | User is socially engineered into sending willingly | High × Med | Risk-scored payment warnings, cooling-off on large first-time sends, scam-pattern interdiction |
| Round-tripping the rewards engine | Fabricate spend to farm crypto rewards | Med × Low | PRD F3.5 anti-abuse: excluded MCCs, refund clawback, velocity caps; ties to compliance §4.4 |

**Refinement:** the new-destination **time-delay + out-of-band confirm** is the highest-ROI
control added in this phase — it neutralizes the single largest real-world crypto-loss
vector (phishing/approval drains) by making theft cancellable.

---

## 5. Compliance / sanctions evasion as an attack on *us*

| Threat | Vector | Rating | Control |
|---|---|---|---|
| Launder through Meridian | Structuring, peel chains, mixers (compliance §4) | High × High (regulatory) | The full monitoring stack; auto-hold on high source-of-funds risk; SAR pipeline |
| Sanctions screening false-negative | Use an *unlabeled* address cluster | Med × Critical (strict liability) | Multiple analytics providers (don't single-source attribution); behavioral typology backstop; conservative indirect-exposure thresholds; rapid list ingestion |
| Geofence bypass | VPN / borrowed identity | Med × Med | Layered geolocation (IP + KYC + device + behavioral); not IP alone |

---

## 6. Smart-contract / on-chain risk (scoped down deliberately)

MVP minimizes smart-contract surface (non-goal: DeFi integrations). Where contracts are
unavoidable (e.g. tokenized T-bill product, on-chain multi-sig):

| Threat | Control |
|---|---|
| Contract bug / reentrancy | Use **audited, battle-tested** contracts (Gnosis Safe et al.), never bespoke unaudited code in v1; formal audit + bug bounty before any custom contract |
| Bridge risk | Avoid bridges in MVP; if unavoidable, use canonical/most-secured only, with exposure caps and monitoring |
| Upgradeable-proxy admin compromise | Admin keys under the same cold-tier multi-sig + timelock as custody; transparency on upgrades |
| Approval/allowance abuse | Never grant unlimited allowances from custody; per-tx scoped approvals |

**Refinement:** explicitly bound the blast radius by *not* building DeFi/bridge surface in
MVP — the cheapest security control is the code you don't write.

---

## 7. Refinement summary — what changed in Phases 1–3 because of this analysis

1. **Hot-tier policy engine** reclassified as a crown jewel → allowlist + velocity circuit
   breaker + HSM isolation + four-eyes/time-delay on policy edits (Phase 1 §3).
2. **All "price" references** → manipulation-resistant aggregate + divergence breaker (Phases 1, 3).
3. **New-destination withdrawal time-delay + out-of-band confirm** added — neutralizes
   phishing/approval-drain, the #1 real loss vector (Phase 1 §4, PRD).
4. **SMS 2FA banned**; passkeys/FIDO2 + device binding mandated (account-takeover defense).
5. **Request signing (HMAC+nonce+timestamp)** + per-key caps on all custody/LP calls.
6. **Fail-closed on money movement** under degradation/DDoS.
7. **MVP smart-contract surface minimized** (no bespoke contracts, no bridges) to shrink blast radius.
8. **Sanctions attribution multi-sourced** (no single analytics provider as a SPOF).

---

## SELF-CRITIQUE LOG (iteration 1 → 2)

1. **❌ v1 threat model obsessed over smart-contract reentrancy.**
   *Critique:* Classic misallocation — our MVP barely uses custom contracts, while the real
   enterprise-crypto losses come from **key/policy compromise, phishing/approval drains,
   and oracle manipulation**. **Fix:** Re-weighted by attacker economics and real-world loss
   data; §1 (custody/policy), §2 (oracle), §4 (customer phishing) are now the headline,
   smart contracts deliberately scoped down (§6).

2. **❌ v1 treated the hot-tier auto-signer as trusted infrastructure.**
   *Critique:* It's the single richest target — own the policy, own the funds. **Fix:** §1
   wraps it in allowlist + velocity circuit breaker + HSM + four-eyes/time-delay on policy
   edits, and names it a crown jewel.

3. **❌ v1 had no answer for phishing/SIM-swap — the most common actual crypto theft.**
   *Critique:* Architecturally elegant but ignores how users actually get drained. **Fix:**
   §4 adds new-destination time-delay (makes theft cancellable), bans SMS 2FA, mandates
   passkeys + device binding.

4. **❌ v1's mitigations were a list, not folded back into the design.**
   *Critique:* A threat model that doesn't change the architecture is theater. **Fix:** §7
   explicitly enumerates the changes pushed back into Phases 1–3.

5. **❌ v1 single-sourced sanctions attribution and price feeds.**
   *Critique:* Single source = single point of failure for both strict-liability sanctions
   and manipulable pricing. **Fix:** multi-source mandated in §2 and §5.

**Carried to Phase 5:** these refinements become non-negotiable invariants in the manifesto.
