'use strict';

const {
  WithdrawalStatus,
  REVERSIBLE_WITHDRAWAL_STATUSES,
  canTransitionWithdrawal,
  LedgerEntryType,
  WITHDRAWAL_COOLDOWN_MS,
} = require('../domain/constants');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  CooldownError,
  InsufficientBalanceError,
} = require('../domain/errors');

/**
 * WithdrawalService
 * -----------------
 * Handles user-initiated payouts and the "failed payout recovery" flow (Q2).
 *
 * Model:
 *   - initiate(): validates 24h cooldown + balance, then RESERVES the money by
 *     writing a negative WITHDRAWAL ledger entry inside one transaction. The
 *     debit and the withdrawal row are created atomically, so the balance can
 *     never go negative and two concurrent initiations can't both pass the
 *     balance check (writers are serialized).
 *   - settle(): the payment gateway later reports the outcome.
 *       success                         -> terminal, nothing to reverse
 *       failed / cancelled / rejected   -> post a +amount WITHDRAWAL_REVERSAL,
 *                                          crediting the balance back so the
 *                                          user can withdraw again (Q2).
 *
 * The 24h cooldown counts only 'initiated' or 'success' withdrawals. A reversed
 * (failed) payout does NOT consume the user's daily withdrawal.
 */
class WithdrawalService {
  constructor(repos, { now } = {}) {
    this.repos = repos;
    this.now = now || (() => Date.now()); // injectable clock for tests
  }

  /**
   * @param {string} userId
   * @param {number} [amountPaise] - Omit/null to withdraw the entire balance.
   */
  initiate(userId, amountPaise = null) {
    const { repos } = this;

    const tx = repos.db.transaction(() => {
      if (!repos.users.get(userId)) throw new NotFoundError(`User not found: ${userId}`);

      // --- 24h cooldown -------------------------------------------------
      const last = repos.withdrawals.latestBlocking(userId);
      if (last) {
        const elapsed = this.now() - Date.parse(last.created_at);
        if (elapsed < WITHDRAWAL_COOLDOWN_MS) {
          throw new CooldownError(
            'Only one withdrawal is allowed every 24 hours.',
            WITHDRAWAL_COOLDOWN_MS - elapsed
          );
        }
      }

      // --- amount + balance --------------------------------------------
      const balance = repos.ledger.balancePaise(userId);
      const amount = amountPaise == null ? balance : amountPaise;

      if (!Number.isInteger(amount)) throw new ValidationError('amountPaise must be an integer');
      if (amount <= 0) throw new InsufficientBalanceError('Nothing available to withdraw.');
      if (amount > balance) {
        throw new InsufficientBalanceError(
          `Requested ${amount} paise exceeds withdrawable balance ${balance} paise.`
        );
      }

      // --- reserve funds atomically ------------------------------------
      const withdrawal = repos.withdrawals.create({ userId, amountPaise: amount });
      repos.ledger.append({
        userId,
        type: LedgerEntryType.WITHDRAWAL,
        amountPaise: -amount,
        withdrawalId: withdrawal.id,
        idempotencyKey: `withdrawal:${withdrawal.id}`,
      });

      return withdrawal;
    });

    return tx();
  }

  /**
   * Report the final outcome of a withdrawal (typically a gateway webhook).
   * @param {string} withdrawalId
   * @param {'success'|'failed'|'cancelled'|'rejected'} status
   */
  settle(withdrawalId, status) {
    const { repos } = this;

    const validTargets = [
      WithdrawalStatus.SUCCESS,
      WithdrawalStatus.FAILED,
      WithdrawalStatus.CANCELLED,
      WithdrawalStatus.REJECTED,
    ];
    if (!validTargets.includes(status)) {
      throw new ValidationError(`Invalid settle status: ${status}`);
    }

    const tx = repos.db.transaction(() => {
      const wd = repos.withdrawals.get(withdrawalId);
      if (!wd) throw new NotFoundError(`Withdrawal not found: ${withdrawalId}`);

      if (!canTransitionWithdrawal(wd.status, status)) {
        throw new ConflictError(
          `Withdrawal ${withdrawalId} is '${wd.status}', cannot move to '${status}'`,
          'WITHDRAWAL_ALREADY_SETTLED'
        );
      }

      repos.withdrawals.updateStatus(withdrawalId, status);

      // Failed payout recovery (Q2): credit the amount back so it becomes
      // withdrawable again. Idempotent via the reversal key.
      let reversed = false;
      if (REVERSIBLE_WITHDRAWAL_STATUSES.includes(status)) {
        const { inserted } = repos.ledger.append({
          userId: wd.user_id,
          type: LedgerEntryType.WITHDRAWAL_REVERSAL,
          amountPaise: wd.amount_paise, // positive credit
          withdrawalId: wd.id,
          idempotencyKey: `withdrawal_reversal:${wd.id}`,
        });
        reversed = inserted;
      }

      return { withdrawalId, status, reversed };
    });

    return tx();
  }

  getBalancePaise(userId) {
    return this.repos.ledger.balancePaise(userId);
  }
}

module.exports = { WithdrawalService };
