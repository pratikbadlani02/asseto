# Phase 2 — Regulatory & Compliance Framework

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Status:** Iterated (v2 — see Self-Critique Log)

> ⚠️ **Not legal advice.** This is an engineering compliance-architecture document.
> The BSA/AML program of record is owned by **Green Dot Bank's BSA Officer**; Meridian
> operates as a service provider / program manager under the bank's program and its own
> FinCEN MSB registration. Every control below requires sign-off by the bank's compliance
> function and outside counsel. Sanctions and licensing law change frequently — treat
> specific thresholds as *current design assumptions to be re-verified*, not settled law.

---

## 1. Regulatory perimeter — who owns which obligation

| Obligation | Primary owner | Meridian's role |
|---|---|---|
| BSA/AML program, SAR/CTR filing | Green Dot Bank (BSA Officer) | Generate alerts, investigate, recommend; bank files |
| FinCEN MSB registration | **Meridian** (as MSB, money transmission/exchange) + the bank | Maintain registration, renew biennially |
| OFAC sanctions screening | Joint — bank ultimately liable | Operate real-time screening engine |
| Travel Rule (FinCEN Recordkeeping/Travel Rules) | **Meridian as the VASP originating/receiving** | Operate Notabene integration |
| State money transmission | Bank exemption where available; else Meridian licenses | Map state-by-state; see §5 |
| KYC/CIP | Bank's CIP program, executed via BaaS | Collect, verify (IDV vendor), risk-rate |
| Securities-law posture of yield product | Counsel + the bank | Flag, do not ship until cleared (cross-ref PRD) |

**Core stance:** Meridian is a registered **MSB** (money transmitter + exchanger of
convertible virtual currency, per FinCEN's 2013 & 2019 guidance) AND operates under
Green Dot Bank's BSA program for the banking functions. We do **not** assume the bank
exemption blankets the crypto money-transmission activity — see the hard lesson in §5.

---

## 2. Compliance matrix (control → trigger → action → owner → evidence)

| # | Domain | Control | Trigger | Automated action | Human action | Evidence retained |
|---|---|---|---|---|---|---|
| C1 | CIP/KYC | Identity verification | Onboarding | IDV (doc + selfie liveness), device fingerprint, dedupe | EDD on fail / high-risk | IDV result, audit log (5 yrs) |
| C2 | KYC | Customer risk rating | Onboarding + periodic | Score: geography, PEP, expected activity, funding source | Approve/decline, set limits | Risk model inputs + version |
| C3 | Sanctions | OFAC SDN + sectoral screening of **person** | Onboarding, daily rescreen | Name/DOB fuzzy match vs SDN/consolidated lists | Adjudicate hits | Match score, decision, list version |
| C4 | Sanctions | OFAC screening of **crypto addresses** | Every deposit/withdrawal | Screen counterparty address vs OFAC-listed addrs + sanctioned-entity clusters (Chainalysis/TRM) | Block + review | Address, cluster, score, txid |
| C5 | Travel Rule | Originator/beneficiary data exchange | Transfer to/from another VASP ≥ threshold | Notabene: VASP discovery, IVMS101 payload exchange, beneficiary validation | Resolve non-custodial / unhosted-wallet cases | Counterparty VASP, payload, attestation |
| C6 | Transaction monitoring | Behavioral rules + ML | All transactions, continuous | Score vs typologies (§4), generate alerts | Investigate, file SAR via bank | Alert, narrative, disposition |
| C7 | CTR | Currency transaction reporting | Cash-equivalent > $10k/day aggregated | Aggregate, flag | Bank files CTR | Aggregation trail |
| C8 | Recordkeeping | Funds Transfer/Travel recordkeeping | Transfers ≥ $3,000 | Capture & retain required fields | — | Records (5 yrs) |
| C9 | Mixer/high-risk | Source/destination-of-funds scoring | Every on/off-chain movement | Chain-analytics risk score; auto-hold ≥ threshold | Disposition held funds | Exposure breakdown |
| C10 | Geofencing | Jurisdiction restrictions | Onboarding + ongoing | Block restricted states/countries (IP + KYC addr + device) | Review VPN/edge cases | Geolocation evidence |

---

## 3. Sanctions / OFAC for crypto wallets

OFAC screening of crypto is fundamentally different from name screening:

1. **List ingestion.** OFAC publishes specific **digital currency addresses** on the SDN
   list (the precedent: Tornado Cash, Blender.io, Garantex-linked addresses, ransomware
   wallets). We ingest these continuously, plus the broader **sanctioned-entity address
   clusters** maintained by Chainalysis/TRM (an address need not be on the SDN list itself
   if it's controlled by a listed entity).
2. **Pre-transaction screening (inbound & outbound).** Before crediting a deposit or
   broadcasting a withdrawal, the destination/source address and its **clustered
   attribution** are screened. Direct hit → hard block + escalate. Indirect exposure
   (N hops, % of funds traceable to sanctioned source) → risk-scored, threshold-gated.
3. **No "we didn't know" defense.** OFAC is strict liability. So screening is *blocking*,
   not advisory, for direct hits, and held-for-review for material indirect exposure.
4. **Sanctioned protocol interaction.** Funds with any traceable exposure to sanctioned
   mixers (e.g. Tornado Cash) are blocked/held regardless of hop count above a materiality
   threshold; disposition requires manual review and likely a blocked-property report.

---

## 4. Transaction-monitoring logic (typologies)

Rules engine + ML scoring, fed by both **fiat/banking events** (from Green Dot BaaS) and
**on-chain analytics** (Chainalysis/TRM/Elliptic). Detection logic, in plain terms:

### 4.1 Structuring / smurfing
- Multiple sub-threshold deposits/withdrawals aggregating > reporting threshold within a
  rolling window (e.g. > $10k aggregate via many < $3k events in 24–72h).
- Many-to-one or one-to-many fan patterns across linked accounts/devices/IPs.
- **Action:** alert; aggregate for CTR; SAR if intent indicators present.

### 4.2 Peel chains
- Classic laundering pattern: a large UTXO/balance moves through a sequence of hops where
  a small amount "peels off" to a cash-out point at each hop while the bulk continues.
- **Detection:** chain-analytics flags the inbound address as the tail of a peel chain
  (sequential transactions, decreasing principal, repeated small off-ramps). Score the
  **inbound exposure**, not just the immediate counterparty.
- **Action:** hold + EDD on source of funds; SAR if unexplained.

### 4.3 High-risk mixer / tumbler interactions
- Direct or N-hop exposure to mixers (Tornado Cash, Wasabi/coinjoin-style services,
  Sinbad, etc.), chain-hopping through privacy coins, or rapid bridge-then-mix patterns.
- **Tiered response by exposure:** sanctioned mixer → block/hold (see §3); non-sanctioned
  privacy tooling → risk-score, EDD, possible de-risking, SAR consideration.

### 4.4 Additional typologies (carried from critique)
- **Rapid in-out / pass-through** (deposit then immediate full withdrawal — no economic
  purpose).
- **Dormant-then-burst** account behavior.
- **New account, high velocity** mismatched to declared activity.
- **Round-tripping** through the card/rewards engine to fabricate spend (cross-ref PRD).
- **Synthetic identity / account-takeover** signals (device, behavioral biometrics).

ML layer scores residual risk and reduces false positives; **rules remain authoritative
for regulatory thresholds** (you cannot let a black-box model decide a CTR).

---

## 5. State-by-state Money Transmitter License (MTL) strategy

This is where v1 was dangerously wrong (see critique). The honest position:

### 5.1 The bank-exemption reality
- Many state MTL statutes exempt the **agent of a chartered bank** or activity conducted
  *by/through* a federally-insured bank. Operating fiat money movement through Green Dot
  Bank can fall within these exemptions **for the fiat banking activity**.
- **BUT** the exemption is **state-specific and activity-specific.** Several states do not
  cleanly exempt the *crypto* money-transmission/exchange leg just because a bank sponsors
  the fiat side. Some states treat virtual-currency transmission under separate authority.

### 5.2 The decision framework (per state)
For each US state we classify the program into one of:
1. **Exempt** — bank-agent exemption clearly covers the activity → operate, document basis.
2. **License required** — obtain Meridian MTL, or route the crypto leg through a
   **licensed partner** (e.g. a licensed crypto liquidity/custody provider that holds the
   MTL/special charter) so Meridian is that partner's agent.
3. **Special regime** — e.g. **New York**: BitLicense (or limited-purpose trust charter)
   for virtual-currency business activity; **Louisiana, others**: VC-specific statutes.
4. **Restricted / launch-later** — geofence out until licensure or partner coverage exists.

### 5.3 Operating model to minimize own-licensing burden
- **Partner-as-licensee** wherever possible: the crypto buy/sell/custody is performed by a
  licensed/chartered provider; Meridian markets and orchestrates. This is the same
  structure that lets fintechs operate nationally without 50 MTLs.
- **Federal MSB registration** with FinCEN regardless (national, mandatory for the
  activity) — this is *registration*, not a substitute for state licensure.
- A **licensing matrix** (50 states + DC + territories) is maintained as living config,
  versioned, with each state's status, legal basis, expiry/renewal, and the geofence flag
  it drives in product (control C10).

---

## SELF-CRITIQUE LOG (iteration 1 → 2)

1. **❌ v1 claimed "the partner-bank model exempts us from all state MTLs."**
   *Critique:* Flat-out wrong and the kind of assumption that ends in a multi-state
   enforcement action. The bank exemption is state- and activity-specific and frequently
   does **not** cover the virtual-currency leg. **Fix:** Rewrote §5 into a per-state
   decision framework (exempt / license / special regime / restricted), added the
   partner-as-licensee structure, and separated FinCEN MSB *registration* (mandatory,
   federal) from state *licensure*. Added NY BitLicense explicitly.

2. **❌ v1 screened sanctioned *names* but treated crypto addresses as an afterthought.**
   *Critique:* OFAC publishes addresses and is strict-liability; indirect/clustered
   exposure is the real risk, not just exact SDN-address matches. **Fix:** §3 now centers
   on address + cluster screening, indirect-exposure scoring, strict-liability blocking,
   and sanctioned-protocol handling.

3. **❌ v1's transaction monitoring was a vague "flag suspicious activity."**
   *Critique:* Useless to engineers and examiners alike. **Fix:** §4 specifies concrete
   typologies (structuring, peel chains, mixers) with detection logic and tiered responses,
   plus a clear rules-vs-ML boundary (rules authoritative for thresholds).

4. **❌ v1 omitted the Travel Rule entirely.**
   *Critique:* A crypto VASP that ignores the Travel Rule is non-compliant on day one,
   especially for VASP-to-VASP transfers; unhosted-wallet and counterparty-VASP discovery
   are the hard parts. **Fix:** Added C5/C8 controls and Notabene + IVMS101 data exchange,
   including the unhosted-wallet edge case.

5. **❌ v1 had no ownership map — "compliance" floated free of the bank.**
   *Critique:* Examiners ask "who owns this control and where's the evidence?" **Fix:**
   §1 perimeter table + §2 matrix with owner + evidence/retention per control.

**Residual risk → Phase 4:** sanctions screening depends on third-party attribution data
(false negatives if a cluster is unlabeled); ML monitoring is an adversarial target
(evasion); geofencing is bypassable (VPN) and needs layered signals.
