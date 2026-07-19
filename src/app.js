'use strict';

const { openDb, migrate } = require('./db');
const { createRepositories } = require('./repositories');
const { AdvancePayoutService } = require('./services/advancePayoutService');
const { ReconciliationService } = require('./services/reconciliationService');
const { WithdrawalService } = require('./services/withdrawalService');
const { rupeesToPaise, paiseToRupees } = require('./domain/money');
const { ValidationError } = require('./domain/errors');

/**
 * Builds the fully-wired application object: repositories + services + a few
 * orchestration helpers. Callers (HTTP server, seed script, tests) share this
 * single entrypoint so behavior is identical everywhere.
 *
 * @param {object} [opts]
 * @param {string} [opts.dbFile]  - SQLite path, or ':memory:' for tests.
 * @param {Function} [opts.now]   - Injectable clock (ms) for the cooldown.
 * @param {Function} [opts.transferFn] - Side-effect for advance transfers.
 */
function createApp({ dbFile, now, transferFn } = {}) {
  const db = migrate(openDb(dbFile));
  const repos = createRepositories(db, { now });

  const advancePayoutService = new AdvancePayoutService(repos, { transferFn });
  const reconciliationService = new ReconciliationService(repos);
  const withdrawalService = new WithdrawalService(repos, { now });

  /** Register a sale (creating the user/brand if needed). Accepts rupees. */
  function createSale({ userId, brand, earning, status = 'pending' }) {
    if (!userId) throw new ValidationError('userId is required');
    if (!brand) throw new ValidationError('brand is required');
    if (typeof earning !== 'number' || earning < 0) {
      throw new ValidationError('earning must be a non-negative number (rupees)');
    }
    repos.users.upsert(userId);
    repos.brands.upsert(brand);
    return repos.sales.create({
      userId,
      brandId: brand,
      earningPaise: rupeesToPaise(earning),
      status,
    });
  }

  /** Human-friendly account summary for a user (rupee values). */
  function getAccountSummary(userId) {
    const balancePaise = repos.ledger.balancePaise(userId);
    return {
      userId,
      withdrawableBalancePaise: balancePaise,
      withdrawableBalance: paiseToRupees(balancePaise),
      sales: repos.sales.listByUser(userId),
      ledger: repos.ledger.listByUser(userId),
      withdrawals: repos.withdrawals.listByUser(userId),
    };
  }

  return {
    db,
    repos,
    advancePayoutService,
    reconciliationService,
    withdrawalService,
    createSale,
    getAccountSummary,
    close: () => db.close(),
  };
}

module.exports = { createApp };
