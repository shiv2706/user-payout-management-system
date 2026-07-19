# Low-Level Design — Affiliate Payout System

## 1. Scope

The system tracks affiliate **sales**, pays **advance payouts** on pending sales,
**reconciles** sales into a terminal state, computes each user's **withdrawable
balance**, processes **withdrawals** (one per 24h), and **recovers failed payouts**.

## 2. Domain model / entities

| Entity | Responsibility | Key fields |
|--------|----------------|-----------|
| **User** | Owner of sales and balance | `id` |
| **Brand** | The affiliate brand a sale belongs to | `id` |
| **Sale** | A single affiliate sale | `id, user_id, brand_id, earning_paise, status, reconciled_at` |
| **AdvancePayout** | Record of an advance actually transferred for a sale | `id, sale_id (UNIQUE), user_id, amount_paise` |
| **Withdrawal** | A user-initiated payout request | `id, user_id, amount_paise, status, settled_at` |
| **LedgerEntry** | One immutable movement of the withdrawable balance | `id, user_id, type, amount_paise (signed), idempotency_key (UNIQUE)` |

**Relationships**

```
User 1───* Sale            User 1───* Withdrawal
User 1───* AdvancePayout   User 1───* LedgerEntry
Brand 1──* Sale
Sale 1───0..1 AdvancePayout      (a sale is advanced at most once)
Sale 1───0..1 LedgerEntry        (reconciliation posts one entry)
Withdrawal 1─1..2 LedgerEntry    (the debit, plus a reversal if it fails)
```

## 3. Why a ledger?

The withdrawable balance is **derived**, never stored as a mutable number:

```
balance(user) = Σ ledger_entries.amount_paise  where user_id = user
```

This is event-sourcing applied to money. It gives an audit trail, makes
failed-payout recovery a simple append (a reversal entry), and eliminates the
classic lost-update race on a counter. Sign convention: **positive = credit** to
the withdrawable balance.

| Event | Entry type | Amount |
|-------|-----------|--------|
| Sale approved | `final_approved` | `+(earning − advance)` |
| Sale rejected | `reject_adjustment` | `−advance` |
| Withdrawal initiated | `withdrawal` | `−amount` |
| Withdrawal failed/cancelled/rejected | `withdrawal_reversal` | `+amount` |

Note the **advance transfer itself is not a withdrawable-balance entry** — it is
money paid directly to the user (recorded in `advance_payouts`). Reconciliation
then nets it out. This is precisely why the PDF example lands on ₹68:
`−4 + 36 + 36`.

## 4. State machines

**Sale**

```
pending ──approve──▶ approved (terminal)
        ──reject───▶ rejected (terminal)
```

**Withdrawal**

```
initiated ──success──▶ success   (terminal, no reversal)
          ──failed────▶ failed    ─┐
          ──cancelled─▶ cancelled  ├─ terminal, posts a reversal (funds returned)
          ──rejected──▶ rejected  ─┘
```

Illegal transitions raise a `409 Conflict`, which is how "reconcile twice" and
"settle twice" are prevented (`src/domain/constants.js`).

## 5. Class / module design

Pure domain (no I/O):
- `domain/money.js` — `rupeesToPaise`, `paiseToRupees`, `computeAdvance` (10%, floored).
- `domain/constants.js` — statuses, ledger types, FSM transition tables, cooldown.
- `domain/errors.js` — typed `DomainError`s mapped to HTTP codes.

Data access:
- `repositories/index.js` — `createRepositories(db, {now})` returns
  `{ users, brands, sales, advancePayouts, withdrawals, ledger }`. Prepared
  statements only; **no business rules**.

Services (each public method runs inside a single DB transaction):
- `AdvancePayoutService.run({userId})` / `.runForSale(saleId)`
- `ReconciliationService.reconcile(saleId, status)` / `.reconcileMany(updates)`
- `WithdrawalService.initiate(userId, amountPaise)` / `.settle(id, status)` / `.getBalancePaise(userId)`

Composition & boundary:
- `app.js` — `createApp({dbFile, now, transferFn})` wires everything; exposes
  `createSale`, `getAccountSummary`.
- `api/` — Express router; converts rupees↔paise and maps `DomainError`→HTTP.

## 6. Key workflows

**Advance payout (idempotent)**

```
for each pending sale without an advance:
    amount = floor(earning * 10%)
    INSERT INTO advance_payouts (sale_id UNIQUE) ON CONFLICT DO NOTHING
    if inserted:  transfer(amount)   // side-effect runs only for the winner
    else:         skip               // already advanced — never pay twice
```

The `UNIQUE(sale_id)` constraint is the guarantee; the application code cannot
violate it even with concurrent job instances.

**Reconciliation**

```
tx:
  assert sale.status == pending           // else 409
  advance = advance_payouts[sale] or 0    // actual amount paid (maybe 0)
  if approved: post +(earning - advance) as final_approved
  if rejected: post -advance             as reject_adjustment
  sale.status = approved|rejected
  (idempotency_key = "sale:<id>:<type>")
```

**Withdrawal**

```
tx:
  if last initiated|success withdrawal within 24h: 429 cooldown
  amount = requested or full balance
  assert 0 < amount <= balance            // else 422
  create withdrawal(initiated)
  post -amount as `withdrawal`            // reserve atomically
```

**Failed payout recovery (Q2)**

```
settle(id, status):
  assert transition initiated -> status   // else 409
  withdrawal.status = status
  if status in {failed, cancelled, rejected}:
      post +amount as `withdrawal_reversal`   // funds withdrawable again
      (idempotency_key = "withdrawal_reversal:<id>")
```

## 7. Concurrency & correctness

- **Writers are serialized** by SQLite; each service op is one transaction, so no
  partial state is observable.
- **Uniqueness constraints** (`advance_payouts.sale_id`, `ledger_entries.idempotency_key`)
  are the durable correctness backstop — they hold regardless of application bugs,
  retries, or races.
- On **Postgres** the same design uses `SERIALIZABLE` (or `SELECT … FOR UPDATE` on
  the user row) plus the identical unique constraints. See `docs/SCHEMA.md`.

## 8. Scaling notes / future work

- Cache a running balance (or periodic snapshot + delta) if `SUM(ledger)` becomes hot.
- Make advance transfers and gateway calls outbox-driven for at-least-once delivery.
- Partition ledger by user for horizontal scale.
- Add authn/z (admin vs user) and request idempotency keys at the HTTP layer.
