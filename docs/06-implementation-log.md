# Phase 6 — Implementation Log (Blueprint → Code)

**Program:** Crypto GreenDot Bank (codename *Meridian*)
**Status:** Iteration 2 of the self-improvement loop — the blueprint stops being documentation
and starts being enforceable code.

This phase implements **MVP build-sequence step #1 (the ledger foundation)** plus the
**transaction-policy engine** from the threat model, on top of the existing working app.
It was built design-first: a parallel design+critique pass produced a vetted spec whose
overriding constraint was *"never break the 15-assertion smoke contract,"* then the code
was written and adversarially reviewed.

---

## What was built

| Blueprint reference | Code | Verified by |
|---|---|---|
| Invariant #3 — integer base units, never floats (USD/USDC/BTC/ETH) | [src/money.js](../src/money.js) | [test/money.test.js](../test/money.test.js) |
| Invariant #1 / PRD L.4.1 — double-entry, balanced per asset | [src/ledger-core.js](../src/ledger-core.js) | [test/ledger-core.test.js](../test/ledger-core.test.js) |
| Immutable journal, source of truth (provisional→settled→reversed) | [src/ledger.js](../src/ledger.js) + DDL in [src/migrate.js](../src/migrate.js) | append-only triggers + deferred balance trigger |
| PRD L.4 — the 6 solvency invariants | [src/invariants.js](../src/invariants.js) | [test/invariants.test.js](../test/invariants.test.js) |
| Write-time assertions + reconciliation hook | [src/invariants-hooks.js](../src/invariants-hooks.js) | wired into `runMoneyOp` |
| Threat-model §4 — new-destination delay, velocity/amount caps | [src/policy.js](../src/policy.js) | [test/policy.test.js](../test/policy.test.js) |
| Atomic journal write inside the money transaction | [src/routes/money.js](../src/routes/money.js) | adversarial review workflow |

**46 pure unit tests pass with `npm test` and no database.**

---

## Key engineering decisions (and why)

1. **The journal is additive, in new tables.** `journal_entries` / `journal_postings`
   run *parallel* to the legacy `accounts.spendable_cents/earn_cents`. The legacy columns
   remain the fast read model and are what the API returns; the journal is the immutable
   double-entry truth. This preserved 100% of the existing behavior while adding the
   enterprise ledger underneath it.

2. **Money stored as `NUMERIC(78,0)` (a uint256), handled as `BigInt`.** Cents fit in a JS
   Number; satoshis and especially wei do not. The money model splits assets into
   `number`-storage (USD, USDC) and `bigint`-storage (BTC, ETH) and refuses any non-integer
   input — `parse('0.001', USD)` and `parse(0.1+0.2, USD)` both throw. No floats reach the ledger.

3. **The journal write lives inside the existing `withTransaction`.** It posts on the
   non-replay path only, using the *same* transaction client, immediately after the
   `transactions` INSERT. A throw rolls back the accounts update, the transactions row, the
   idempotency claim, and the journal together — atomic by construction. A replayed
   idempotent request returns *before* reaching the journal code, and a partial unique index
   on `(user_id, idem_key)` is the belt-and-suspenders backstop against a double-post.

4. **The policy engine is opt-in (`POLICY_ENABLED`, default off)** — exactly like the
   existing `chain.js`. Off, the app is byte-for-byte unchanged. On (with no caps set), only
   the new-destination hold fires, and seeded/known recipients are marked `preexisting` so
   they pass instantly — which is *why the smoke test's send to "Maria Alvarez" still works*.

5. **Pure-first design.** All decision logic (money math, double-entry balancing, the six
   invariants, policy decisions) lives in pure, DB-free modules so it is exhaustively
   unit-testable without infrastructure. Only the thin DB-binding layer (`ledger.js`, the
   route wiring, the DDL) requires a live Postgres — and that is the part the adversarial
   review scrutinized hardest.

---

## Honestly deferred (needs a live DB or an external vendor)

- **DB-integration tests** for the transaction path (replay writes zero journal rows;
  forced journal-INSERT failure leaves accounts unchanged; concurrent-send deadlock soak).
  Requires Postgres; the existing smoke suite covers the happy-path contract.
- **Reconciliation loaders** for L4.2 (chain RPC: hot/warm/cold balances + in-flight feed)
  and L4.3 (partner-bank FBO omnibus statement). The *predicates* are implemented and
  unit-tested; the data feeds are stubs.
- **The provisional→settled job** and the L4.6 SLA sweep / circuit-breaker alerting need a
  scheduler; the supporting index and status lifecycle are in place.
- **Policy enforcement in production** (turning `POLICY_ENABLED` on, setting caps, the
  step-up auth and held-transfer release UX) is a deployment task.

---

## Next iterations (the loop continues)

1. Stand up a disposable Postgres (Docker/Render branch) and add the DB-integration tests
   above, then run the existing smoke suite green against the journal-enabled build.
2. Implement the provisional→settled reconciliation job + proof-of-reserves attestation
   (Phase 1 §5) against the journal.
3. Build PRD F3 (interchange-funded crypto rewards) on the now-real multi-asset ledger,
   exercising the spread/`convert` path and the L4.5 reward-funding invariant end-to-end.
