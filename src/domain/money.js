'use strict';

/**
 * Money is ALWAYS represented internally as an integer number of paise
 * (1 rupee = 100 paise). We never use floating-point rupees for storage or
 * arithmetic, because 0.1 + 0.2 !== 0.3 in IEEE-754 and money bugs are
 * unacceptable. Conversions to/from rupees happen only at the API boundary.
 */

const PAISE_PER_RUPEE = 100;

/** Advance payout rate: 10% of earnings. */
const ADVANCE_RATE_NUMERATOR = 10;
const ADVANCE_RATE_DENOMINATOR = 100;

function assertInteger(paise, label = 'amount') {
  if (!Number.isInteger(paise)) {
    throw new Error(`${label} must be an integer number of paise, got: ${paise}`);
  }
}

/** Convert rupees (may be fractional) to integer paise. */
function rupeesToPaise(rupees) {
  if (typeof rupees !== 'number' || Number.isNaN(rupees)) {
    throw new Error(`Invalid rupee amount: ${rupees}`);
  }
  // Round to nearest paise to absorb float representation error.
  return Math.round(rupees * PAISE_PER_RUPEE);
}

/** Convert integer paise to a rupee number (for display / API responses). */
function paiseToRupees(paise) {
  assertInteger(paise, 'paise');
  return paise / PAISE_PER_RUPEE;
}

/**
 * Advance payout = 10% of earnings.
 * We floor to the nearest paise so the platform never advances more than 10%
 * (conservative: any sub-paise remainder is settled at reconciliation).
 */
function computeAdvance(earningPaise) {
  assertInteger(earningPaise, 'earningPaise');
  if (earningPaise < 0) throw new Error('earningPaise cannot be negative');
  return Math.floor((earningPaise * ADVANCE_RATE_NUMERATOR) / ADVANCE_RATE_DENOMINATOR);
}

module.exports = {
  PAISE_PER_RUPEE,
  rupeesToPaise,
  paiseToRupees,
  computeAdvance,
  assertInteger,
};
