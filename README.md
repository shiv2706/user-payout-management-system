# Affiliate Payout Management System

A Low-Level Design (LLD) **and** working implementation of a system that manages
user payouts for affiliate sales — advance payouts, reconciliation, withdrawals,
and failed-payout recovery.

Built with **Node.js**, **Express**, and **SQLite** (via `better-sqlite3`). Money
is handled correctly with integer paise and a ledger-based balance model, and the
core correctness rules (idempotent advances, atomic withdrawals) are enforced at
the database layer.

---

## Table of contents

- [Problem summary](#problem-summary)
- [Quick start](#quick-start)
- [The worked example (₹68)](#the-worked-example-68)
- [Architecture](#architecture)
- [Key design decisions & trade-offs](#key-design-decisions--trade-offs)
- [Edge cases & failure handling](#edge-cases--failure-handling)
- [API reference](#api-reference)
- [Project layout](#project-layout)
- [Further docs](#further-docs)

---

## Problem summary

1. **Advance payout** — every `pending` sale is eligible for an advance of **10%**
   of its earnings. A sale must **never** be advanced twice, even if the job runs
   many times or concurrently.
2. **Reconciliation** — an admin moves each sale to `approved` or `rejected`:
   - **Approved** → user is owed `earning − advanceAlreadyPaid`.
   - **Rejected** → the advance was unearned, so it is **clawed back**: `−advance`.
3. **Withdrawal** — a user can withdraw their balance at most **once per 24 hours**.
4. **Failed payout recovery** — if a withdrawal is later `failed` / `cancelled` /
   `rejected`, the amount is **credited back** and the user may withdraw it again.

## Quick start

```bash
npm install          # installs express + better-sqlite3 (prebuilt binary)
npm test             # runs the full test suite (unit + end-to-end)
npm run seed         # prints the PDF's worked example, reproducing ₹68
npm start            # starts the REST API on http://localhost:3000/api
```

> Requires **Node 18+**. The demo and tests use an in-memory database, so they
> leave nothing behind. `npm start` persists to `./data/payout.db` (override with
> `DATABASE_FILE`).

## The worked example (₹68)

`npm run seed` reproduces the exact scenario from the assignment:

| Sale | Earning | Advance paid | Final adjustment |
|------|--------:|-------------:|-----------------:|
| Rejected | ₹40 | ₹4 | **−₹4** |
| Approved | ₹40 | ₹4 | **+₹36** |
| Approved | ₹40 | ₹4 | **+₹36** |
| | | | **Total = ₹68** |

The demo also runs the advance job twice (proving idempotency), enforces the 24h
cooldown, and shows a failed payout being recovered and re-withdrawn.

## Architecture

```
             HTTP (Express)                rupees ↔ paise at the boundary
                  │
          ┌───────┴────────┐
          │   Services     │   business rules, each op wrapped in a DB transaction
          │  ┌──────────┐  │
          │  │ Advance  │  │   pays 10%, idempotent via UNIQUE(sale_id)
          │  │ Reconcile│  │   posts signed ledger entries netting the advance
          │  │ Withdraw │  │   24h cooldown, atomic reserve, failed-payout recovery
          │  └──────────┘  │
          └───────┬────────┘
          ┌───────┴────────┐
          │ Repositories   │   thin data access, prepared statements
          └───────┬────────┘
          ┌───────┴────────┐
          │ SQLite         │   UNIQUE constraints = the real correctness guarantee
          └────────────────┘
```

The **balance is derived from an append-only ledger**, not stored in a mutable
column:

```
withdrawableBalance(user) = SUM(ledger_entries.amount_paise WHERE user = user)
```

Entry types (sign convention: `+` credits the withdrawable balance):

| Type | Sign | When |
|------|------|------|
| `final_approved` | `+ (earning − advance)` | sale approved |
| `reject_adjustment` | `− advance` | sale rejected (clawback) |
| `withdrawal` | `− amount` | withdrawal initiated (funds reserved) |
| `withdrawal_reversal` | `+ amount` | payout failed/cancelled/rejected |

See [`docs/LLD.md`](docs/LLD.md) for the full design and [`docs/SCHEMA.md`](docs/SCHEMA.md)
for the schema/ER model.

## Key design decisions & trade-offs

**1. Money as integer paise, never floats.**
`0.1 * earning` in floating point silently corrupts money. All storage and
arithmetic use integer paise (`src/domain/money.js`); rupees appear only at the
API boundary.

**2. Idempotency is enforced by the database, not by application `if`-checks.**
`UNIQUE(advance_payouts.sale_id)` makes it physically impossible to advance a sale
twice — even under concurrent job runs, one `INSERT` wins and the rest are no-ops.
Every balance mutation carries an `idempotency_key` (`UNIQUE`), so retried requests
(reconcile, withdraw, reversal) can't double-post. This is the single most
important decision in the design.

**3. Ledger-based balance (event sourcing for money) instead of a `balance` column.**
- ✅ Full audit trail, trivial to explain any balance, and failed-payout recovery
  is just another entry (a reversal) rather than a risky in-place mutation.
- ✅ No lost-update race on a mutable counter.
- ⚠️ `SUM()` on every read. Fine at this scale; at high volume you'd add a cached
  running balance or periodic snapshots (noted in the LLD).

**4. Reconciliation uses the *actual* advance paid (which may be 0).**
If the advance job never ran for a sale, approving it pays the full earning and
rejecting it adjusts nothing. The math stays correct regardless of job ordering.

**5. Atomic "reserve on initiate" for withdrawals.**
Initiating a withdrawal writes the negative ledger entry and the withdrawal row in
one transaction, so the balance can never go negative and two concurrent
withdrawals can't both pass the balance check.

**6. The 24h cooldown counts only live withdrawals.**
`initiated` and `success` withdrawals consume the daily quota; a `failed` one does
not — which is exactly what "allow the user to withdraw that amount again" (Q2)
requires. The clock is injectable, so this is deterministically testable.

## Edge cases & failure handling

- Advance job run multiple times / concurrently → each sale advanced exactly once.
- Sale reconciled **before** its advance runs → advance treated as 0.
- Reconciling an already-reconciled sale → `409 SALE_ALREADY_RECONCILED` (FSM guard).
- Withdraw more than balance → `422 INSUFFICIENT_BALANCE`.
- Second withdrawal within 24h → `429 WITHDRAWAL_COOLDOWN` (with `retryAfterMs`).
- Withdraw with zero/negative balance → rejected.
- Settling a withdrawal twice → blocked by the withdrawal FSM; reversal posts once.
- Rejected sale with a 0 advance → no `-0`, no spurious ledger entry.

Every one of these is covered by a test in [`test/`](test/).

## Known limitations & assumptions

I've called these out deliberately rather than hide them — each has a clear
production path documented in [`docs/LLD.md`](docs/LLD.md#8-scaling-notes--future-work).

- **Advance transfer vs. the DB write is a dual-write.** The demo `transferFn` is a
  stub invoked inside the DB transaction. With a *real* payment gateway this is the
  classic dual-write problem (crash after transfer, before commit → risk of
  re-pay on retry). The correct production design is an **outbox**: commit the
  advance intent in the transaction, then a separate worker performs the transfer
  with at-least-once delivery, deduped by `sale_id`. The idempotency key already in
  place makes that safe to add.
- **Assumption — the 24h cooldown counts only live withdrawals.** A `failed` /
  `cancelled` / `rejected` payout does **not** consume the daily quota, so the user
  can immediately re-withdraw (my reading of Q2). If the intended rule is "one
  *attempt* per 24h regardless of outcome," it's a one-line change in
  `WithdrawalService.latestBlocking`. I'd confirm this with product.
- **Balance is `SUM(ledger)` on every read** — correct and simple at this scale; a
  cached running balance / snapshot is the scaling path.
- **No authn/z** (admin vs. user roles) and **no pagination** on list endpoints —
  intentionally out of scope for this exercise, noted as future work.

## API reference

Base path `/api`. Full details in [`docs/API.md`](docs/API.md).

| Method & path | Purpose |
|---|---|
| `POST /sales` | Create a pending sale |
| `GET  /users/:userId/sales` | List a user's sales |
| `POST /jobs/advance-payout` | Run the advance-payout job (idempotent) |
| `POST /sales/:saleId/reconcile` | Reconcile a sale (`approved`/`rejected`) |
| `POST /reconcile` | Batch reconcile |
| `GET  /users/:userId/balance` | Withdrawable balance |
| `GET  /users/:userId/account` | Full account: sales, ledger, withdrawals |
| `POST /users/:userId/withdrawals` | Initiate a withdrawal |
| `POST /withdrawals/:id/settle` | Gateway callback: `success`/`failed`/`cancelled`/`rejected` |

## Project layout

```
src/
  domain/        money, constants, state machines, errors  (pure, no I/O)
  db/            SQLite connection + schema.sql + migration
  repositories/  thin data-access layer (prepared statements)
  services/      business logic (advance, reconcile, withdraw)
  api/           Express server + routes
  app.js         wires repositories + services together
scripts/
  seed-demo.js   reproduces the PDF example end-to-end
test/            node:test unit + integration tests
docs/            LLD, schema, API
```

## Further docs

- [`docs/LLD.md`](docs/LLD.md) — low-level design, class design, workflows.
- [`docs/SCHEMA.md`](docs/SCHEMA.md) — tables, relationships, indexes, Postgres notes.
- [`docs/API.md`](docs/API.md) — endpoint reference with request/response examples.
