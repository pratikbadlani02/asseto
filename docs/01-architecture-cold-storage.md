# Phase 1 — Enterprise Architecture & Custody

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Doc owner:** Principal Engineer / Crypto Banking Architect
**Status:** Iterated (v2 — see Self-Critique Log at end)

> ⚠️ **Scope disclaimer.** This is engineering/architecture documentation. It is not
> legal, tax, or regulatory advice. Every custody, settlement, and licensing decision
> below must be ratified by the partner bank's BSA officer, licensed counsel, and a
> qualified custodian's compliance team before any production deployment.

---

## 1. Operating model & the "who holds what" question

The single most important architectural decision is **we are not a chartered bank and
we are not a custodian.** Meridian is a program manager / fintech sitting on top of two
regulated entities:

| Function | Provider (regulated entity) | What they actually hold |
|---|---|---|
| FDIC-insured deposits, card issuance, ACH/wire rails | **Green Dot Bank, N.A.** (BaaS sponsor) | USD in FBO ("For Benefit Of") omnibus accounts |
| Crypto custody (private keys) | **Qualified custodian** (Fireblocks-secured, or Anchorage Digital / Coinbase Custody / BitGo Trust as the chartered custodian of record) | Private key shares / on-chain assets |
| Liquidity / execution | **Institutional LPs & prime brokers** (B2C2, Cumberland, Galaxy, Coinbase Prime) | Inventory + two-sided quotes |

**Meridian never takes sole custody of customer private keys and never commingles
customer fiat with operating funds.** This is the line that keeps the program inside
the partner-bank exemption and out of "unregistered money transmitter / unregistered
exchange" territory. (Cross-ref: `02-compliance-framework.md` §MTL.)

---

## 2. End-to-end reference architecture

```
                         ┌───────────────────────────────────────────────┐
                         │                CLIENT TIER                     │
                         │  iOS / Android / Web (Meridian app)            │
                         │  device attestation · biometric · secure enclave│
                         └───────────────┬───────────────────────────────┘
                                         │ mTLS + OAuth2 (PKCE) + DPoP
                         ┌───────────────▼───────────────────────────────┐
                         │              EDGE / BFF TIER                    │
                         │  WAF · API gateway · rate limit · request-sign  │
                         └───────────────┬───────────────────────────────┘
                                         │
        ┌────────────────────────────────┼────────────────────────────────┐
        │                                │                                 │
┌───────▼────────┐            ┌──────────▼──────────┐          ┌───────────▼──────────┐
│  CORE BANKING  │            │   LEDGER SERVICE    │          │   CRYPTO SERVICES     │
│  (Green Dot     │            │  double-entry,      │          │  custody-orchestrator │
│   BaaS APIs)    │◄──────────►│  immutable journal, │◄────────►│  (Fireblocks/Copper)  │
│  KYC · accounts │  reconcile │  sub-ledgers,       │  postings│  pricing · execution  │
│  cards · ACH    │            │  reconciliation     │          │  on/off-ramp · settle │
└───────┬────────┘            └──────────┬──────────┘          └───────────┬──────────┘
        │                                │                                 │
┌───────▼────────┐            ┌──────────▼──────────┐          ┌───────────▼──────────┐
│ FBO USD omnibus │            │  Postgres (OLTP) +  │          │  HOT / WARM / COLD    │
│ @ Green Dot Bank│            │  append-only event  │          │  wallet tiers (MPC)   │
│ FDIC pass-through│           │  store (Kafka/WAL)  │          │  + HSM + policy engine│
└────────────────┘            └─────────────────────┘          └───────────────────────┘
        │                                                                  │
        └──────────────────────  COMPLIANCE PLANE  ───────────────────────┘
   (Chainalysis/TRM screening · OFAC · Travel Rule (Notabene) · case mgmt · SAR filing)
```

### Design principles
1. **Ledger is the source of truth, not the chain or the bank.** Every value movement is
   a double-entry posting in our ledger *first*; on-chain settlement and BaaS calls are
   *consequences* that get reconciled back. This is how Meridian's existing demo already
   works (integer cents, server-side commit) — we extend the same discipline to crypto
   sub-ledgers denominated in base units (satoshis, wei, micro-USDC).
2. **Custody orchestration is abstracted.** We integrate Fireblocks as the primary
   custody/transfer layer (MPC-CMP), but the `custody-orchestrator` service exposes a
   provider-agnostic interface so Copper ClearLoop, BitGo, or Anchorage can be added or
   swapped without touching product code. No vendor lock at the product layer.
3. **Every external boundary is idempotent and signed.** Reuses the `Idempotency-Key`
   pattern already in the codebase; extends it with request signing (HMAC + nonce) on
   custody and LP calls.

---

## 3. Custody: MPC vs multi-sig, and the tiered wallet model

### 3.1 MPC-CMP as the default, multi-sig for the deepest cold tier
- **Hot & warm tiers: MPC (Fireblocks MPC-CMP / Copper).** Threshold signing (e.g. 3-of-4
  key shares) with no single private key ever existing in one place. Faster signing,
  programmable transaction-authorization policies (TAP), no on-chain multi-sig footprint
  or per-chain script complexity.
- **Deep cold tier: native multi-sig + MPC, geographically sharded.** For the largest
  reserve, a Gnosis-Safe-style m-of-n (e.g. 4-of-7) where key shares are held by separate
  officers across separate jurisdictions, in HSMs / air-gapped signers, with **time-locked
  withdrawals** and **mandatory dual-approval out-of-band confirmation**.

> Multi-sig and MPC are *complementary*, not competing. MPC gives us operational speed
> and policy programmability; on-chain multi-sig at the cold tier gives us cryptographic,
> externally-verifiable enforcement that survives a full compromise of our orchestration
> layer.

### 3.2 Hot / Warm / Cold distribution

| Tier | Target % of AUC | Purpose | Keys | Authorization | Max single tx | SLA to move |
|---|---|---|---|---|---|---|
| **Hot** | **2–4%** | Instant customer withdrawals, real-time card settlement, intraday LP fills | MPC, auto-signing within policy | Policy engine (no human) under per-tx + rolling-window caps | Low (e.g. ≤ $25k) | seconds |
| **Warm** | **10–15%** | Daily ops float, scheduled rebalances, treasury ops | MPC, semi-automated | 1 human approver + policy | Medium (e.g. ≤ $500k) | minutes |
| **Cold** | **82–88%** | Long-term reserve / proof-of-reserves backing | Multi-sig + MPC, air-gapped | 3+ officers, out-of-band, time-locked | Unbounded but slow | hours–days |

Ratios are **dynamic, not fixed** — they are governed by the rebalancing engine (§3.3)
and tightened automatically during volatility or threat-elevation (cross-ref
`04-threat-model.md` circuit breakers).

### 3.3 Automated rebalancing triggers
The treasury service continuously evaluates:
- **Hot-tier floor breach:** hot balance < `expected_outflow(next 4h) × safety_factor(1.5)`
  → pull from warm. If warm also low → page treasury, initiate cold withdrawal (slow path).
- **Hot-tier ceiling breach:** hot balance > `cap` → sweep excess to warm/cold
  (reduce hot-wallet attack surface — never hold more hot than needed).
- **Per-asset drift:** an asset's tier ratio drifts > ±X% from target → rebalance that asset.
- **Velocity anomaly:** outflow rate exceeds Nσ of trailing baseline → **freeze auto-sweep,
  require human** (anti-drain circuit breaker).
- **Time-of-day / liquidity-window:** large cold→warm pre-funding scheduled into deep-liquidity
  windows to minimize slippage.

All sweeps are themselves transactions through the policy engine: allowlisted destination
addresses only, amount caps, velocity caps, and four-eyes above thresholds.

---

## 4. Settlement architecture — instant fiat ↔ crypto on/off ramps

The customer experience is "instant." The reality is **we pre-fund and net-settle.** The
customer never waits for on-chain finality or ACH clearing; Meridian's balance sheet
absorbs the timing gap, and we manage that gap with liquidity buffers and limits.

### 4.1 On-ramp (USD → crypto), instant UX
```
1. User taps "Buy 500 USDC".
2. BFF → pricing service: lock a quote (LP two-sided price + Meridian spread), TTL ~10s.
3. Ledger: provisional double-entry posting (debit user USD sub-ledger,
   credit user USDC sub-ledger) — atomic, server-side, idempotent.
4. User sees funds INSTANTLY (internal balance). No chain wait.
5. ASYNC settlement:
   a. Debit FBO USD (already the customer's cash, pre-funded into the account).
   b. Execute against LP from warm inventory  → Meridian inventory rebalances.
   c. If user later withdraws ON-CHAIN, custody-orchestrator broadcasts from hot tier.
6. Reconciliation job matches ledger postings ↔ LP fills ↔ on-chain txids ↔ FBO movement.
```
Key point: steps 1–4 are synchronous and instant; step 5 is async netting. The **quote
lock + spread** (cross-ref `03-product-prd.md` spread monetization) covers execution and
slippage risk during the async window.

### 4.2 Off-ramp (crypto → USD), instant UX
Symmetric: provisional ledger posting → instant USD availability in spendable balance →
async sell into LP, sweep crypto from hot tier, credit FBO. Withdrawal/sell limits and
hot-tier liquidity gate the synchronous "instant" promise; above limits, the user is
quoted a settlement window.

### 4.3 Card settlement (crypto-funded spend)
Card authorizations hit Green Dot's processor in **fiat** (Visa/Mastercard rails). At
authorization we place a **hold on the USD-equivalent** of the user's crypto/stablecoin
balance using a locked quote; at clearing (T+0/T+1) we execute the actual crypto→USD
conversion and reconcile. Stablecoin-funded spend is near-par; volatile-asset-funded spend
carries a conversion spread + a small volatility buffer disclosed up front.

### 4.4 Why pre-funding beats "true" atomic settlement here
On-chain finality (minutes) and ACH (1–2 days) cannot meet a debit-card or P2P UX SLA.
Atomic swaps / PvP exist but don't span the fiat banking rail. So we **own the float and
the timing risk**, bound it with limits + liquidity buffers + spread, and make it
*provably solvent* via the ledger + proof-of-reserves (cross-ref §5).

---

## 5. Proof-of-reserves & solvency

- Hourly attestation job: `sum(customer crypto sub-ledger balances per asset)` must
  reconcile to `sum(on-chain balances across hot+warm+cold) + in-flight LP settlements`.
  Any drift beyond tolerance → P1 incident, auto-freeze of new on-ramps for that asset.
- Cryptographic proof-of-reserves (Merkle-tree of customer liabilities + signed wallet
  attestations) published on a cadence; never expose individual balances.
- Fiat side: FBO omnibus reconciled to USD sub-ledger daily against Green Dot statements.

---

## SELF-CRITIQUE LOG (iteration 1 → 2)

**v1 draft (what I first wrote) and why I rejected it:**

1. **❌ v1 treated Meridian as the custodian holding keys directly.**
   *Critique:* That is the fastest path to being classified as an unlicensed custodian/MSB
   in every state and would blow up the partner-bank model. **Fix:** Inserted §1 operating
   model — keys live with a qualified custodian, fiat with Green Dot in FBO accounts;
   Meridian is program manager only. This single change cascades through compliance.

2. **❌ v1 said "use multi-sig wallets" without distinguishing MPC.**
   *Critique:* Vague and operationally naive — pure on-chain multi-sig is slow, leaks the
   signer set on-chain, and is painful across heterogeneous chains. **Fix:** §3.1 now
   specifies MPC-CMP for hot/warm (speed + policy programmability) and reserves on-chain
   multi-sig for the deep cold tier (externally verifiable enforcement). Justified *why both*.

3. **❌ v1 used fixed hot/warm/cold ratios (5/15/80) as static config.**
   *Critique:* Static ratios are a liquidity and security liability — too much hot during
   calm, too little during a withdrawal storm. **Fix:** §3.3 makes ratios dynamic with
   explicit floor/ceiling/velocity/drift triggers and ties tightening to threat elevation.

4. **❌ v1 implied on/off-ramps settle on-chain in real time.**
   *Critique:* Physically impossible to meet a card/P2P SLA against chain finality + ACH.
   **Fix:** §4 reframed around pre-funding + async net settlement, with the float/timing
   risk explicitly owned and bounded by limits, liquidity buffers, and spread — and made
   honest about it in §4.4.

5. **❌ v1 had no solvency story.**
   *Critique:* An enterprise crypto bank without continuous reserve reconciliation is how
   you become the next collapse headline. **Fix:** Added §5 proof-of-reserves with
   auto-freeze on drift, hooking the ledger as source of truth.

**Residual risk carried into Phase 4:** hot-tier auto-signing policy engine is now the
crown-jewel attack surface; oracle/pricing dependence for quotes; LP counterparty risk.
These are explicitly handed to `04-threat-model.md`.
