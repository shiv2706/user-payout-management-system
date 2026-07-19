'use strict';

const { computeAdvance } = require('../domain/money');
const { NotFoundError } = require('../domain/errors');

/**
 * AdvancePayoutService
 * --------------------
 * Pays every eligible PENDING sale an advance of 10% of its earning.
 *
 * IDEMPOTENCY (the crux of the assignment):
 *   "Once an advance payout has been successfully transferred, the same sale
 *    must never receive another advance payout, even if the job runs multiple
 *    times."
 *
 * We guarantee this at the database layer with UNIQUE(advance_payouts.sale_id).
 * The job simply attempts an insert per eligible sale; the DB rejects any
 * duplicate. This holds even if two job instances run at the same time — one
 * insert wins, the other is a no-op. No application-level lock required.
 */
class AdvancePayoutService {
  constructor(repos, { transferFn } = {}) {
    this.repos = repos;
    // Pluggable "money transfer" side-effect. In production this calls the
    // payment gateway; in tests/demo it's a no-op. It is invoked ONLY for the
    // insert that actually won, so we never transfer twice.
    this.transferFn = transferFn || (() => {});
  }

  /**
   * Run the advance-payout job.
   * @param {object} [opts]
   * @param {string} [opts.userId] - Restrict to one user (optional).
   * @returns {{ paid: Array, skipped: number, totalPaidPaise: number }}
   */
  run({ userId = null } = {}) {
    const { repos } = this;

    // The whole job runs in a single transaction. better-sqlite3 serializes
    // writers, so concurrent job runs cannot interleave partial state.
    const job = repos.db.transaction(() => {
      const eligible = repos.sales.listAdvanceEligible(userId);
      const paid = [];
      let skipped = 0;
      let totalPaidPaise = 0;

      for (const sale of eligible) {
        const amountPaise = computeAdvance(sale.earning_paise);

        const { inserted } = repos.advancePayouts.insertIfAbsent({
          saleId: sale.id,
          userId: sale.user_id,
          amountPaise,
        });

        if (!inserted) {
          // Lost the race / already advanced -> never pay again.
          skipped += 1;
          continue;
        }

        // Only the winning insert triggers the real transfer.
        this.transferFn({ userId: sale.user_id, saleId: sale.id, amountPaise });
        paid.push({ saleId: sale.id, userId: sale.user_id, amountPaise });
        totalPaidPaise += amountPaise;
      }

      return { paid, skipped, totalPaidPaise };
    });

    return job();
  }

  /** Advance a single sale on demand (same idempotency guarantee). */
  runForSale(saleId) {
    const { repos } = this;
    const sale = repos.sales.get(saleId);
    if (!sale) throw new NotFoundError(`Sale not found: ${saleId}`);

    const tx = repos.db.transaction(() => {
      if (sale.status !== 'pending') {
        return { inserted: false, reason: 'not_pending' };
      }
      const amountPaise = computeAdvance(sale.earning_paise);
      const { inserted } = repos.advancePayouts.insertIfAbsent({
        saleId: sale.id,
        userId: sale.user_id,
        amountPaise,
      });
      if (inserted) {
        this.transferFn({ userId: sale.user_id, saleId: sale.id, amountPaise });
      }
      return { inserted, amountPaise };
    });

    return tx();
  }
}

module.exports = { AdvancePayoutService };
