# Phase 3 — Product Requirements Document (MVP)

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Status:** Iterated (v2 — see Self-Critique Log)
**Audience:** Eng, Product, Compliance, Treasury

> ⚠️ The yield product (§F1) is **securities-law gated**. It does not ship until counsel
> and the bank clear the structure. See critique #1.

---

## 0. MVP scope & non-goals

**In scope (MVP):**
- F1 — Yield-bearing stablecoin accounts (*gated; structure-dependent*)
- F2 — Crypto-backed credit lines
- F3 — Real-time crypto-rewards debit card
- L — The ledger & accounting system that underpins all three

**Explicit non-goals (v1 launch):** native staking, DeFi protocol integrations, NFT
support, margin trading, more than 3 supported chains, lending *to* third parties.

---

## F1. Yield-bearing stablecoin accounts

### Problem
Users hold idle stablecoins (USDC) earning nothing while inflation erodes fiat savings.

### Requirements
- **F1.1** User can allocate USDC (and USD, auto-converted) to a "Yield" balance, separate
  from spendable — *reuses Meridian's existing `earn` sub-balance separation pattern.*
- **F1.2** Yield is **accrued daily, paid daily or monthly**, displayed as APY with a clear
  "variable, not guaranteed, not FDIC-insured" disclosure.
- **F1.3** Instant liquidity: move Yield→Spendable with no lockup (subject to the same
  pre-funding/limit model as off-ramp).
- **F1.4** Full transparency on **source of yield** (see below) — no opaque "we generate
  returns" language.

### Source-of-yield (this determines legality, not just economics)
| Model | Yield source | Regulatory posture |
|---|---|---|
| **A. Reserve-passthrough** | Interest on USD reserves / T-bills backing held cash (à la a money-market-like structure, or pass-through of stablecoin issuer reserve yield) | Lower risk; structure as bank-deposit-linked or a registered product |
| **B. Overcollateralized lending** | Lending stablecoins to vetted institutional borrowers, overcollateralized | **High risk — likely a security** (the BlockFi precedent). Do not ship without registration/exemption |
| **C. On-chain T-bill tokens** | Tokenized money-market funds | Securities product — partner with a registered issuer |

**MVP default: Model A** (lowest regulatory risk), explicitly structured with counsel.
Models B/C are roadmap, gated.

### Acceptance criteria
- APY shown is the **net** rate after Meridian's spread; gross/net both disclosed.
- Daily accrual is computed by the ledger, not the UI; reconciles to the yield source.
- A user with $0 spendable but funds in Yield **cannot** overspend (server-side, as today).

---

## F2. Crypto-backed credit lines

### Problem
Users want USD liquidity without selling (and triggering a taxable event on) their crypto.

### Requirements
- **F2.1** User pledges supported collateral (BTC/ETH/USDC) into a custody-held,
  segregated collateral position (MPC, cold-tier-backed).
- **F2.2** A USD credit line is opened at a conservative **LTV** (e.g. 40–50% for BTC/ETH,
  higher for stablecoin collateral), drawable to spendable balance or card.
- **F2.3** **Margin/liquidation engine:**
  - Maintenance LTV threshold (e.g. 65%). Crossing it → margin call (add collateral or repay).
  - Hard liquidation LTV (e.g. 80%) → partial auto-liquidation of collateral to restore
    health, with a fee and full disclosure of the waterfall.
  - **Liquidations are gradual/partial** to avoid liquidating the whole position on a wick.
- **F2.4** Real-time health factor shown to user with proactive alerts (push at 60%, 70%).
- **F2.5** Collateral valuation uses a **manipulation-resistant price** (multi-source,
  median, TWAP-smoothed — cross-ref `04-threat-model.md` oracle section). **Never a single
  spot feed.**

### Acceptance criteria
- No draw can push origination LTV past the configured max.
- Margin-call and liquidation paths are covered by deterministic tests on price scenarios
  (gap-down, flash-crash, oracle-divergence).
- Interest accrues per-second in the ledger; APR disclosed; Reg Z / lending-disclosure
  requirements satisfied (counsel-gated).

---

## F3. Real-time crypto-rewards debit card

### Problem
Users want "stack crypto on every swipe" without the volatility/timing being a footgun.

### Requirements
- **F3.1** Card runs on Green Dot/Visa rails, settles in **USD** to the merchant (§Phase 1 §4.3).
- **F3.2** Rewards: configurable %, in the user's chosen asset (BTC/ETH/USDC), credited
  **at settlement (T+0/T+1), not authorization** — because auth amounts change (tips,
  fuel holds). Reward = `f(merchant category, tier) × cleared_amount`.
- **F3.3** Rewards are funded from **interchange revenue**, not the user's principal — this
  must be true in the ledger (reward postings debit a Meridian rewards-expense account).
- **F3.4** Reward crypto is bought from inventory at a locked quote; user sees the asset
  amount credited and the USD-equivalent at credit time.
- **F3.5** Anti-abuse: rewards excluded on cash-equivalent MCCs, reversed on refunds/chargebacks,
  velocity-capped (cross-ref round-tripping typology in compliance §4.4).

### Acceptance criteria
- Reward credited only after clearing; refunded txns claw back the proportional reward.
- Reward funding never debits a customer balance (verified by ledger invariant test).
- 1099 / tax-reporting data captured for reward issuance (crypto rewards are taxable events).

---

## L. Ledger & accounting system

This is the backbone. Meridian's demo already enforces **double-entry-grade discipline**
(integer cents, server-side atomic commits, idempotency). The enterprise ledger generalizes it.

### L.1 Principles
- **Strict double-entry.** Every posting balances; nothing is created or destroyed, only
  moved between accounts. Customer balances, FBO, inventory, fee-income, gas-expense,
  rewards-expense, spread-income are all ledger accounts.
- **Multi-asset, multi-precision.** Each asset has its own integer base unit: USD in cents,
  BTC in satoshis (1e8), ETH/wei (1e18), USDC in micro-units (1e6). **No floats. Ever.**
  All math in integers; display formatting is a presentation concern.
- **Immutable journal.** Append-only event store (the existing WAL/event-store pattern);
  corrections are *reversing entries*, never edits. Full audit trail for examiners.
- **Provisional vs settled.** Postings carry a state: `provisional` (instant UX) → `settled`
  (reconciled to chain/LP/FBO) → or `reversed`. Reconciliation jobs (Phase 1 §5) drive
  transitions; unreconciled provisional balances are monitored and capped.

### L.2 Handling gas / network fees without degrading UX

The naïve approach (charge the user exact gas at withdrawal time) creates a terrible UX:
unpredictable, sometimes-exceeds-the-amount, and confusing. Instead:

| Fee type | When incurred | How handled | UX |
|---|---|---|---|
| **On-chain withdrawal gas** | User withdraws on-chain | **Fee estimate locked & shown before confirm**; Meridian pays actual gas from a gas-expense account, recovers via the displayed network fee + batching savings | User sees one all-in number, confirms once |
| **Internal transfers / card spend / yield** | Always | **Zero on-chain footprint** — these are ledger-only postings, no gas at all | Instant, free |
| **Deposits (inbound gas)** | Paid by sender | N/A to Meridian | — |
| **Rebalancing / sweep gas** | Treasury ops | Meridian operating expense, optimized via **batching, fee markets, L2s, off-peak scheduling** | Invisible to user |

Key insight: **most user actions never touch the chain** because the ledger is internal.
Gas is only real at the on/off-ramp boundary, where we quote it once, lock it, and absorb
estimation variance into spread. Batching multiple users' withdrawals amortizes gas.

### L.3 Spread monetization (honest, disclosed)
- On every buy/sell/convert/withdrawal-fx, Meridian applies a **spread** over the LP price
  (e.g. a few dozen bps, tiered by size/asset/volatility).
- The spread is a **distinct ledger income account** — never hidden inside the price math in
  a way we can't audit. We can show users the LP mid + our fee separately if required by
  disclosure rules.
- Spread covers: execution/slippage during the async settlement window, gas estimation
  variance, custody cost, and margin. It is the primary revenue line alongside interchange
  and net interest margin on credit lines.
- **Volatility buffer:** for volatile-asset conversions a small additional buffer covers
  price movement during the pre-funding gap; unused buffer accrues to income, disclosed.

### L.4 Invariants (enforced as tests + runtime assertions)
1. `Σ(all postings in any journal entry) == 0` per asset.
2. `Σ(customer sub-ledger, asset X) == on-chain(hot+warm+cold, X) + in-flight(X)` within tolerance.
3. `Σ(customer USD sub-ledger) == FBO omnibus balance` (daily).
4. No customer balance can go negative (extends existing server-side check).
5. Reward/yield postings never debit a customer principal account.
6. Every `provisional` posting resolves to `settled` or `reversed` within SLA.

---

## SELF-CRITIQUE LOG (iteration 1 → 2)

1. **❌ v1 advertised a fixed high APY on a lending-funded yield product as a flagship feature.**
   *Critique:* That is almost exactly the BlockFi/Celsius/Voyager pattern — a yield product
   funded by undisclosed lending is very likely an unregistered security, and "guaranteed
   APY" is a compliance landmine. **Fix:** F1 now defaults to the lowest-risk
   reserve-passthrough model, gates lending/tokenized models behind registration, mandates
   source-of-yield transparency, and kills "guaranteed" language ("variable, not guaranteed,
   not FDIC-insured").

2. **❌ v1's credit line used spot price and liquidated the full position at one threshold.**
   *Critique:* Single-spot valuation is trivially oracle-manipulable, and full liquidation
   on a momentary wick is how users get wrecked and sue. **Fix:** F2.5 mandates
   multi-source median + TWAP valuation; F2.3 makes liquidation gradual/partial with a
   margin-call stage and proactive health alerts.

3. **❌ v1 funded card rewards without specifying the source — implying they came "from us."**
   *Critique:* If rewards silently come from customer balances or unfunded promises, that's
   both an accounting lie and a regulatory problem. **Fix:** F3.3 ties rewards to
   interchange revenue with a ledger invariant (L.4 #5) that rewards never debit principal;
   added clawback-on-refund and tax-reporting capture.

4. **❌ v1 charged users raw gas at withdrawal and used floating-point for crypto amounts.**
   *Critique:* Raw gas = unpredictable, sometimes-larger-than-the-send UX disasters; floats =
   rounding errors that break double-entry and lose money. **Fix:** L.2 quote-locks an
   all-in fee and makes internal actions gas-free; L.1 mandates integer base units per asset,
   no floats, ever.

5. **❌ v1 hid the spread inside the exchange rate.**
   *Critique:* Unauditable and potentially deceptive. **Fix:** L.3 makes spread a distinct,
   disclosable income account with a separate volatility buffer.

6. **❌ v1 had no ledger invariants — "trust the code."**
   *Critique:* An enterprise ledger needs machine-checkable solvency invariants, not vibes.
   **Fix:** L.4 enumerates six invariants enforced as tests + runtime assertions, tying back
   to Phase 1 proof-of-reserves.

**Residual risk → Phase 4:** pricing/oracle dependence (F2, rewards, conversions); the
rewards engine and round-tripping abuse; provisional-posting window as a fraud/settlement
risk; gas-estimation variance under congestion.
