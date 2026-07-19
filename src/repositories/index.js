'use strict';

const crypto = require('crypto');

/**
 * Thin data-access layer over the SQLite connection. Each repository exposes
 * intention-revealing methods; services compose them inside transactions.
 *
 * These repositories contain NO business rules — only persistence. Business
 * rules live in src/services/*.
 */
function createRepositories(db, { now: clock } = {}) {
  // All persisted timestamps come from one injectable clock so time-based
  // rules (e.g. the 24h withdrawal cooldown) are deterministic in tests.
  const nowMs = clock || (() => Date.now());
  const now = () => new Date(nowMs()).toISOString();
  const uid = (prefix) => `${prefix}_${crypto.randomUUID()}`;

  const users = {
    upsert(id) {
      db.prepare(
        `INSERT INTO users (id, created_at) VALUES (?, ?)
         ON CONFLICT(id) DO NOTHING`
      ).run(id, now());
      return this.get(id);
    },
    get(id) {
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    },
  };

  const brands = {
    upsert(id) {
      db.prepare(
        `INSERT INTO brands (id, created_at) VALUES (?, ?)
         ON CONFLICT(id) DO NOTHING`
      ).run(id, now());
      return this.get(id);
    },
    get(id) {
      return db.prepare('SELECT * FROM brands WHERE id = ?').get(id);
    },
  };

  const sales = {
    create({ userId, brandId, earningPaise, status = 'pending' }) {
      const id = uid('sale');
      db.prepare(
        `INSERT INTO sales (id, user_id, brand_id, earning_paise, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, userId, brandId, earningPaise, status, now());
      return this.get(id);
    },
    get(id) {
      return db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
    },
    listByUser(userId) {
      return db.prepare('SELECT * FROM sales WHERE user_id = ? ORDER BY created_at').all(userId);
    },
    /** Pending sales for a user that do NOT yet have an advance payout. */
    listAdvanceEligible(userId) {
      return db
        .prepare(
          `SELECT s.* FROM sales s
           LEFT JOIN advance_payouts ap ON ap.sale_id = s.id
           WHERE s.status = 'pending' AND ap.id IS NULL
             AND (? IS NULL OR s.user_id = ?)
           ORDER BY s.created_at`
        )
        .all(userId ?? null, userId ?? null);
    },
    markReconciled(id, status) {
      db.prepare(
        `UPDATE sales SET status = ?, reconciled_at = ? WHERE id = ?`
      ).run(status, now(), id);
      return this.get(id);
    },
  };

  const advancePayouts = {
    /**
     * Insert an advance payout. Relies on UNIQUE(sale_id): if a row already
     * exists this is a no-op and returns { inserted: false }.
     */
    insertIfAbsent({ saleId, userId, amountPaise }) {
      const info = db
        .prepare(
          `INSERT INTO advance_payouts (id, sale_id, user_id, amount_paise, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(sale_id) DO NOTHING`
        )
        .run(uid('adv'), saleId, userId, amountPaise, now());
      return { inserted: info.changes === 1 };
    },
    getBySale(saleId) {
      return db.prepare('SELECT * FROM advance_payouts WHERE sale_id = ?').get(saleId);
    },
  };

  const withdrawals = {
    create({ userId, amountPaise }) {
      const id = uid('wd');
      db.prepare(
        `INSERT INTO withdrawals (id, user_id, amount_paise, status, created_at)
         VALUES (?, ?, ?, 'initiated', ?)`
      ).run(id, userId, amountPaise, now());
      return this.get(id);
    },
    get(id) {
      return db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
    },
    updateStatus(id, status) {
      db.prepare(
        `UPDATE withdrawals SET status = ?, settled_at = ? WHERE id = ?`
      ).run(status, now(), id);
      return this.get(id);
    },
    listByUser(userId) {
      return db
        .prepare('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY created_at DESC')
        .all(userId);
    },
    /**
     * Most recent withdrawal that still "counts" against the 24h cooldown.
     * Reversed payouts (failed/cancelled/rejected) do NOT block a retry.
     */
    latestBlocking(userId) {
      return db
        .prepare(
          `SELECT * FROM withdrawals
           WHERE user_id = ? AND status IN ('initiated','success')
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(userId);
    },
  };

  const ledger = {
    /**
     * Append a signed entry. Idempotent via UNIQUE(idempotency_key):
     * a duplicate key is ignored and reported as { inserted: false }.
     */
    append({ userId, type, amountPaise, idempotencyKey, saleId = null, withdrawalId = null }) {
      const info = db
        .prepare(
          `INSERT INTO ledger_entries
             (id, user_id, type, amount_paise, sale_id, withdrawal_id, idempotency_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(idempotency_key) DO NOTHING`
        )
        .run(uid('led'), userId, type, amountPaise, saleId, withdrawalId, idempotencyKey, now());
      return { inserted: info.changes === 1 };
    },
    balancePaise(userId) {
      const row = db
        .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS bal FROM ledger_entries WHERE user_id = ?')
        .get(userId);
      return row.bal;
    },
    listByUser(userId) {
      return db
        .prepare('SELECT * FROM ledger_entries WHERE user_id = ? ORDER BY created_at')
        .all(userId);
    },
  };

  return { db, users, brands, sales, advancePayouts, withdrawals, ledger };
}

module.exports = { createRepositories };
