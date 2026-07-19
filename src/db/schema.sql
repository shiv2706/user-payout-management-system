-- =====================================================================
-- Affiliate Payout System — schema
--
-- Money is stored as INTEGER paise everywhere (never floats).
-- Idempotency and correctness are enforced at the DB layer via UNIQUE
-- constraints, so even buggy/racing application code cannot double-pay.
-- Written for SQLite; Postgres notes are in docs/SCHEMA.md.
-- =====================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,          -- e.g. "john_doe"
  created_at  TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- brands
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS brands (
  id          TEXT PRIMARY KEY,          -- e.g. "brand_1"
  created_at  TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- sales
--   Each sale starts 'pending'. An admin later reconciles it to
--   'approved' or 'rejected' (a one-way terminal transition).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id),
  brand_id       TEXT NOT NULL REFERENCES brands(id),
  earning_paise  INTEGER NOT NULL CHECK (earning_paise >= 0),
  status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at     TEXT NOT NULL,
  reconciled_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_sales_user_status ON sales(user_id, status);

-- ---------------------------------------------------------------------
-- advance_payouts
--   One row = one advance actually transferred for a sale.
--   UNIQUE(sale_id) is THE idempotency guarantee: a sale can be advanced
--   at most once, no matter how many times the advance job runs or how
--   many run concurrently.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS advance_payouts (
  id             TEXT PRIMARY KEY,
  sale_id        TEXT NOT NULL UNIQUE REFERENCES sales(id),
  user_id        TEXT NOT NULL REFERENCES users(id),
  amount_paise   INTEGER NOT NULL CHECK (amount_paise >= 0),
  created_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_advance_user ON advance_payouts(user_id);

-- ---------------------------------------------------------------------
-- withdrawals
--   A user-initiated payout request against their withdrawable balance.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS withdrawals (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id),
  amount_paise   INTEGER NOT NULL CHECK (amount_paise > 0),
  status         TEXT NOT NULL DEFAULT 'initiated'
                   CHECK (status IN ('initiated','success','failed','cancelled','rejected')),
  created_at     TEXT NOT NULL,
  settled_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_user_created ON withdrawals(user_id, created_at);

-- ---------------------------------------------------------------------
-- ledger_entries
--   Append-only source of truth for the WITHDRAWABLE balance.
--   balance(user) = SUM(amount_paise) WHERE user_id = user.
--   Sign convention: positive credits the user's withdrawable balance,
--   negative debits it.
--
--   idempotency_key makes every balance mutation exactly-once:
--     - reconcile:      "sale:<saleId>:<type>"
--     - withdraw:       "withdrawal:<withdrawalId>"
--     - failed-recover: "withdrawal_reversal:<withdrawalId>"
--   A retried operation collides on this UNIQUE key and is safely ignored.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_entries (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id),
  type             TEXT NOT NULL
                     CHECK (type IN ('final_approved','reject_adjustment',
                                     'withdrawal','withdrawal_reversal')),
  amount_paise     INTEGER NOT NULL,          -- signed
  sale_id          TEXT REFERENCES sales(id),
  withdrawal_id    TEXT REFERENCES withdrawals(id),
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger_entries(user_id);
