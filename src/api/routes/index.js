'use strict';

const express = require('express');
const { paiseToRupees, rupeesToPaise } = require('../../domain/money');
const { DomainError, ValidationError } = require('../../domain/errors');

/** async wrapper so thrown DomainErrors reach the error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Builds an Express router bound to a wired app (from createApp()).
 * Request/response bodies use rupees; conversion to paise happens here.
 */
function buildRouter(app) {
  const router = express.Router();

  router.get('/health', (_req, res) => res.json({ ok: true }));

  // --- Sales ----------------------------------------------------------
  router.post(
    '/sales',
    wrap((req, res) => {
      const sale = app.createSale(req.body);
      res.status(201).json(serializeSale(sale));
    })
  );

  router.get(
    '/users/:userId/sales',
    wrap((req, res) => {
      res.json(app.repos.sales.listByUser(req.params.userId).map(serializeSale));
    })
  );

  // --- Advance payout job --------------------------------------------
  router.post(
    '/jobs/advance-payout',
    wrap((req, res) => {
      const result = app.advancePayoutService.run({ userId: req.body?.userId ?? null });
      res.json({
        paidCount: result.paid.length,
        skipped: result.skipped,
        totalPaid: paiseToRupees(result.totalPaidPaise),
        paid: result.paid.map((p) => ({ ...p, amount: paiseToRupees(p.amountPaise) })),
      });
    })
  );

  // --- Reconciliation -------------------------------------------------
  router.post(
    '/sales/:saleId/reconcile',
    wrap((req, res) => {
      const { status } = req.body || {};
      const r = app.reconciliationService.reconcile(req.params.saleId, status);
      res.json({
        saleId: r.saleId,
        status: r.status,
        earning: paiseToRupees(r.earningPaise),
        advancePaid: paiseToRupees(r.advancePaise),
        finalAdjustment: paiseToRupees(r.finalAdjustmentPaise),
      });
    })
  );

  router.post(
    '/reconcile',
    wrap((req, res) => {
      const updates = req.body?.updates;
      if (!Array.isArray(updates)) throw new ValidationError('Body must be { updates: [...] }');
      res.json(app.reconciliationService.reconcileMany(updates));
    })
  );

  // --- Balance / account ---------------------------------------------
  router.get(
    '/users/:userId/balance',
    wrap((req, res) => {
      const paise = app.withdrawalService.getBalancePaise(req.params.userId);
      res.json({ userId: req.params.userId, withdrawableBalance: paiseToRupees(paise) });
    })
  );

  router.get(
    '/users/:userId/account',
    wrap((req, res) => {
      const s = app.getAccountSummary(req.params.userId);
      res.json({
        userId: s.userId,
        withdrawableBalance: s.withdrawableBalance,
        sales: s.sales.map(serializeSale),
        ledger: s.ledger.map(serializeLedger),
        withdrawals: s.withdrawals.map(serializeWithdrawal),
      });
    })
  );

  // --- Withdrawals ----------------------------------------------------
  router.post(
    '/users/:userId/withdrawals',
    wrap((req, res) => {
      const { amount } = req.body || {};
      const amountPaise = amount == null ? null : rupeesToPaise(amount);
      const wd = app.withdrawalService.initiate(req.params.userId, amountPaise);
      res.status(201).json(serializeWithdrawal(wd));
    })
  );

  // Gateway/webhook callback reporting the payout outcome.
  router.post(
    '/withdrawals/:withdrawalId/settle',
    wrap((req, res) => {
      const { status } = req.body || {};
      res.json(app.withdrawalService.settle(req.params.withdrawalId, status));
    })
  );

  // --- Error handling -------------------------------------------------
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, _next) => {
    if (err instanceof DomainError) {
      const body = { error: err.code, message: err.message };
      if (err.retryAfterMs != null) body.retryAfterMs = err.retryAfterMs;
      return res.status(err.httpStatus).json(body);
    }
    // Unexpected: log and return 500 without leaking internals.
    console.error(err);
    return res.status(500).json({ error: 'INTERNAL', message: 'Internal server error' });
  });

  return router;
}

// --- serializers (paise -> rupees at the boundary) --------------------
function serializeSale(s) {
  return {
    id: s.id,
    userId: s.user_id,
    brand: s.brand_id,
    status: s.status,
    earning: paiseToRupees(s.earning_paise),
    createdAt: s.created_at,
    reconciledAt: s.reconciled_at,
  };
}

function serializeLedger(l) {
  return {
    id: l.id,
    type: l.type,
    amount: paiseToRupees(l.amount_paise),
    saleId: l.sale_id,
    withdrawalId: l.withdrawal_id,
    createdAt: l.created_at,
  };
}

function serializeWithdrawal(w) {
  return {
    id: w.id,
    userId: w.user_id,
    amount: paiseToRupees(w.amount_paise),
    status: w.status,
    createdAt: w.created_at,
    settledAt: w.settled_at,
  };
}

module.exports = { buildRouter };
