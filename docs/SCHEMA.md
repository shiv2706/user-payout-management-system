# Database Schema

Authoritative DDL: [`src/db/schema.sql`](../src/db/schema.sql). Money is stored as
**integer paise** everywhere.

## ER diagram

```mermaid
erDiagram
    USERS ||--o{ SALES : has
    USERS ||--o{ ADVANCE_PAYOUTS : has
    USERS ||--o{ WITHDRAWALS : has
    USERS ||--o{ LEDGER_ENTRIES : has
    BRANDS ||--o{ SALES : has
    SALES ||--o| ADVANCE_PAYOUTS : "advanced once"
    SALES ||--o| LEDGER_ENTRIES : "reconciled"
    WITHDRAWALS ||--o{ LEDGER_ENTRIES : "debit + reversal"

    USERS { text id PK }
    BRANDS { text id PK }
    SALES {
        text id PK
        text user_id FK
        text brand_id FK
        int earning_paise
        text status "pending|approved|rejected"
        text reconciled_at
    }
    ADVANCE_PAYOUTS {
        text id PK
        text sale_id FK "UNIQUE"
        text user_id FK
        int amount_paise
    }
    WITHDRAWALS {
        text id PK
        text user_id FK
        int amount_paise
        text status "initiated|success|failed|cancelled|rejected"
        text settled_at
    }
    LEDGER_ENTRIES {
        text id PK
        text user_id FK
        text type
        int amount_paise "signed"
        text sale_id FK
        text withdrawal_id FK
        text idempotency_key "UNIQUE"
    }
```

## Tables

### `sales`
Each sale starts `pending`. `status` is `CHECK`-constrained. Index
`(user_id, status)` supports listing eligible pending sales.

### `advance_payouts`
One row per advance actually transferred. **`UNIQUE(sale_id)`** is the idempotency
guarantee — a sale can be advanced at most once.

### `withdrawals`
User-initiated payouts. `amount_paise > 0` enforced by `CHECK`. Index
`(user_id, created_at)` supports the 24h cooldown lookup.

### `ledger_entries`
Append-only, the source of truth for the withdrawable balance.
**`UNIQUE(idempotency_key)`** makes every balance mutation exactly-once. Keys:

| Operation | Key format |
|-----------|-----------|
| Reconcile | `sale:<saleId>:<type>` |
| Withdraw | `withdrawal:<withdrawalId>` |
| Failed-payout reversal | `withdrawal_reversal:<withdrawalId>` |

`balance(user) = SUM(amount_paise) WHERE user_id = user`.

## Design notes

- **No stored balance column** — deliberately derived from the ledger for
  auditability and to avoid lost-update races. Trade-off and mitigation in
  [`LLD.md`](LLD.md#3-why-a-ledger) / §8.
- **Signed amounts** keep the balance a single `SUM`, and reversals are just a
  positive counter-entry.

## Porting to Postgres

- `TEXT` timestamps → `timestamptz`; `INTEGER` paise → `BIGINT`.
- Keep the same `UNIQUE` constraints — they carry the correctness guarantees.
- Wrap service operations in `SERIALIZABLE` transactions, or take
  `SELECT … FOR UPDATE` on the user row before the balance check in `initiate()`.
- Consider a `balances` materialized/summary table updated in the same
  transaction once `SUM(ledger)` becomes a hotspot.
