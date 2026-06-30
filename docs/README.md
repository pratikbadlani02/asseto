# Crypto GreenDot Bank — Enterprise Launch Documentation (*Meridian*)

Enterprise-readiness blueprint produced over five sequential phases, each hardened through
an explicit self-critique cycle (v1 → critique → v2). Read in order; each builds on the last.

| # | Doc | What it covers |
|---|---|---|
| 1 | [Enterprise Architecture & Cold Storage](01-architecture-cold-storage.md) | Program-manager operating model, end-to-end architecture, MPC vs multi-sig, hot/warm/cold tiers + dynamic rebalancing, pre-funded settlement, proof-of-reserves |
| 2 | [Regulatory & Compliance Framework](02-compliance-framework.md) | Regulatory perimeter, control matrix, OFAC crypto-address screening, transaction-monitoring typologies (structuring/peel chains/mixers), per-state MTL strategy + Travel Rule |
| 3 | [Product Requirements (MVP)](03-product-prd.md) | Yield accounts (securities-gated), crypto-backed credit lines, real-time crypto-rewards card, and the multi-asset double-entry ledger (gas/fees/spread + invariants) |
| 4 | [Attack-Vector Analysis & Refinement](04-threat-model.md) | STRIDE + attack-tree threat model weighted by attacker economics; refinements folded back into Phases 1–3 |
| 5 | [Blueprint & Manifesto](05-blueprint-manifesto.md) | The 12 non-negotiable invariants, definitive diagram, MVP build sequence, launch gates, honest limitations |
| 6 | [Implementation Log](06-implementation-log.md) | Blueprint → code: the multi-asset double-entry ledger, 6 solvency invariants, and transaction-policy engine actually built on the app, with 46 passing unit tests |

> ⚠️ **Engineering documentation, not legal advice.** Every custody, settlement, licensing,
> and securities decision herein requires sign-off from the partner bank's BSA Officer, a
> qualified custodian, and outside counsel before any production launch.

## How this was built
Five phases, each with a `SELF-CRITIQUE LOG` at the bottom recording what the first draft
got wrong and why the second draft is more robust. The thread connecting all five: **a
crypto bank is a provably-solvent double-entry ledger settling across two regulated rails,
wrapped in a strict-liability compliance plane and a drain-resistant security posture.**
