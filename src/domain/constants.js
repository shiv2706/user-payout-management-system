'use strict';

/** Sale lifecycle statuses. */
const SaleStatus = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

/** A sale can only be reconciled out of PENDING, into a terminal state. */
const SALE_TRANSITIONS = Object.freeze({
  [SaleStatus.PENDING]: [SaleStatus.APPROVED, SaleStatus.REJECTED],
  [SaleStatus.APPROVED]: [],
  [SaleStatus.REJECTED]: [],
});

function canTransitionSale(from, to) {
  return (SALE_TRANSITIONS[from] || []).includes(to);
}

/** Withdrawal (payout to user) lifecycle statuses. */
const WithdrawalStatus = Object.freeze({
  INITIATED: 'initiated', // money reserved (debited from withdrawable balance)
  SUCCESS: 'success',     // terminal, money reached the user
  FAILED: 'failed',       // terminal-but-reversible
  CANCELLED: 'cancelled', // terminal-but-reversible
  REJECTED: 'rejected',   // terminal-but-reversible
});

/** Outcomes that mean the payout did NOT reach the user -> must be reversed. */
const REVERSIBLE_WITHDRAWAL_STATUSES = Object.freeze([
  WithdrawalStatus.FAILED,
  WithdrawalStatus.CANCELLED,
  WithdrawalStatus.REJECTED,
]);

const WITHDRAWAL_TRANSITIONS = Object.freeze({
  [WithdrawalStatus.INITIATED]: [
    WithdrawalStatus.SUCCESS,
    WithdrawalStatus.FAILED,
    WithdrawalStatus.CANCELLED,
    WithdrawalStatus.REJECTED,
  ],
  [WithdrawalStatus.SUCCESS]: [],
  [WithdrawalStatus.FAILED]: [],
  [WithdrawalStatus.CANCELLED]: [],
  [WithdrawalStatus.REJECTED]: [],
});

function canTransitionWithdrawal(from, to) {
  return (WITHDRAWAL_TRANSITIONS[from] || []).includes(to);
}

/** Ledger entry types. Sign convention: '+' credits withdrawable balance. */
const LedgerEntryType = Object.freeze({
  FINAL_APPROVED: 'final_approved',           // + (earning - advance)
  REJECT_ADJUSTMENT: 'reject_adjustment',     // - advance (clawback)
  WITHDRAWAL: 'withdrawal',                    // - amount (reserve on initiate)
  WITHDRAWAL_REVERSAL: 'withdrawal_reversal',  // + amount (failed payout recovery)
});

/** Withdrawal cooldown: one withdrawal per 24h. */
const WITHDRAWAL_COOLDOWN_MS = 24 * 60 * 60 * 1000;

module.exports = {
  SaleStatus,
  canTransitionSale,
  WithdrawalStatus,
  REVERSIBLE_WITHDRAWAL_STATUSES,
  canTransitionWithdrawal,
  LedgerEntryType,
  WITHDRAWAL_COOLDOWN_MS,
};
