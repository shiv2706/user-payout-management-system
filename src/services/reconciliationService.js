'use strict';

const { SaleStatus, canTransitionSale, LedgerEntryType } = require('../domain/constants');
const { NotFoundError, ValidationError, ConflictError } = require('../domain/errors');

/**
 * ReconciliationService
 * ---------------------
 * An admin reconciles a PENDING sale into APPROVED or REJECTED. The financial
 * effect is posted to the ledger, netting out any advance already paid.
 *
 *   Approved: final = earning - advancePaid           (credit)
 *   Rejected: final = -advancePaid  (clawback)        (debit)
 *
 * The advance amount used is the one ACTUALLY paid (from advance_payouts),
 * which may be 0 if the advance job never ran for this sale. This keeps the
 * math correct regardless of job ordering.
 *
 * Idempotency: the ledger entry uses key "sale:<id>:<type>". Re-running
 * reconcile (e.g. a retried request) posts nothing new. The sale status
 * transition is also guarded by the state machine.
 */
class ReconciliationService {
  constructor(repos) {
    this.repos = repos;
  }

  /**
   * @param {string} saleId
   * @param {'approved'|'rejected'} status
   */
  reconcile(saleId, status) {
    const { repos } = this;

    if (status !== SaleStatus.APPROVED && status !== SaleStatus.REJECTED) {
      throw new ValidationError(`Reconcile status must be 'approved' or 'rejected', got '${status}'`);
    }

    const tx = repos.db.transaction(() => {
      const sale = repos.sales.get(saleId);
      if (!sale) throw new NotFoundError(`Sale not found: ${saleId}`);

      if (!canTransitionSale(sale.status, status)) {
        throw new ConflictError(
          `Sale ${saleId} is '${sale.status}' and cannot be reconciled to '${status}'`,
          'SALE_ALREADY_RECONCILED'
        );
      }

      const advance = repos.advancePayouts.getBySale(saleId);
      const advancePaise = advance ? advance.amount_paise : 0;

      let type;
      let amountPaise;
      if (status === SaleStatus.APPROVED) {
        type = LedgerEntryType.FINAL_APPROVED;
        amountPaise = sale.earning_paise - advancePaise; // net of advance
      } else {
        type = LedgerEntryType.REJECT_ADJUSTMENT;
        // claw back unearned advance (guard against -0 when advance is 0)
        amountPaise = advancePaise === 0 ? 0 : -advancePaise;
      }

      repos.sales.markReconciled(saleId, status);

      // Only post a ledger entry when there is a balance effect.
      if (amountPaise !== 0) {
        repos.ledger.append({
          userId: sale.user_id,
          type,
          amountPaise,
          saleId,
          idempotencyKey: `sale:${saleId}:${type}`,
        });
      }

      return {
        saleId,
        status,
        earningPaise: sale.earning_paise,
        advancePaise,
        finalAdjustmentPaise: amountPaise,
      };
    });

    return tx();
  }

  /** Convenience: reconcile many sales; returns per-sale results. */
  reconcileMany(updates) {
    return updates.map((u) => this.reconcile(u.saleId, u.status));
  }
}

module.exports = { ReconciliationService };
