'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

/** Build a fresh in-memory app; optional fixed clock (ms) for cooldown tests. */
function freshApp(nowMs) {
  const clock = { t: nowMs ?? 1_700_000_000_000 };
  const app = createApp({ dbFile: ':memory:', now: () => clock.t });
  return { app, clock };
}

test('reproduces the PDF example: final payout = ₹68', () => {
  const { app } = freshApp();
  const sales = [
    app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
    app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
    app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
  ];

  const adv = app.advancePayoutService.run({ userId: 'john_doe' });
  assert.equal(adv.totalPaidPaise, 1200); // ₹12

  app.reconciliationService.reconcile(sales[0].id, 'rejected'); // -4
  app.reconciliationService.reconcile(sales[1].id, 'approved'); // +36
  app.reconciliationService.reconcile(sales[2].id, 'approved'); // +36

  assert.equal(app.withdrawalService.getBalancePaise('john_doe'), 6800); // ₹68
  app.close();
});

test('advance payout is idempotent across repeated job runs', () => {
  const { app } = freshApp();
  const sale = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 50 });

  const r1 = app.advancePayoutService.run();
  const r2 = app.advancePayoutService.run();
  const r3 = app.advancePayoutService.run();

  assert.equal(r1.paid.length, 1);
  assert.equal(r2.paid.length, 0);
  assert.equal(r3.paid.length, 0);

  // Exactly one advance row exists for the sale.
  const adv = app.repos.advancePayouts.getBySale(sale.id);
  assert.equal(adv.amount_paise, 500); // ₹5
  app.close();
});

test('approved sale nets out the advance; rejected claws it back', () => {
  const { app } = freshApp();
  const approved = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 30 });
  const rejected = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 50 });
  app.advancePayoutService.run();

  const a = app.reconciliationService.reconcile(approved.id, 'approved');
  assert.equal(a.advancePaise, 300);
  assert.equal(a.finalAdjustmentPaise, 2700); // 30 - 3 = ₹27

  const r = app.reconciliationService.reconcile(rejected.id, 'rejected');
  assert.equal(r.advancePaise, 500);
  assert.equal(r.finalAdjustmentPaise, -500); // -₹5
  app.close();
});

test('reconciling without any advance uses advance = 0', () => {
  const { app } = freshApp();
  // No advance job runs at all.
  const approved = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 40 });
  const rejected = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 40 });

  const a = app.reconciliationService.reconcile(approved.id, 'approved');
  assert.equal(a.finalAdjustmentPaise, 4000); // full earning, nothing advanced

  const r = app.reconciliationService.reconcile(rejected.id, 'rejected');
  assert.equal(r.finalAdjustmentPaise, 0); // nothing to claw back

  assert.equal(app.withdrawalService.getBalancePaise('u1'), 4000);
  app.close();
});

test('a sale cannot be reconciled twice', () => {
  const { app } = freshApp();
  const sale = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 40 });
  app.reconciliationService.reconcile(sale.id, 'approved');
  assert.throws(
    () => app.reconciliationService.reconcile(sale.id, 'rejected'),
    /cannot be reconciled/
  );
  app.close();
});

test('withdrawal reserves funds and enforces the 24h cooldown', () => {
  const { app, clock } = freshApp();
  app.createSale({ userId: 'u1', brand: 'brand_1', earning: 100 });
  const sale = app.repos.sales.listByUser('u1')[0];
  app.reconciliationService.reconcile(sale.id, 'approved'); // +₹100

  const wd = app.withdrawalService.initiate('u1', 3000); // ₹30
  assert.equal(wd.status, 'initiated');
  assert.equal(app.withdrawalService.getBalancePaise('u1'), 7000); // reserved

  // Second withdrawal within 24h is blocked.
  assert.throws(() => app.withdrawalService.initiate('u1', 1000), /24 hours/);

  // After 24h it is allowed again.
  clock.t += 24 * 60 * 60 * 1000 + 1;
  const wd2 = app.withdrawalService.initiate('u1', 1000);
  assert.equal(wd2.status, 'initiated');
  app.close();
});

test('cannot withdraw more than the withdrawable balance', () => {
  const { app } = freshApp();
  app.createSale({ userId: 'u1', brand: 'brand_1', earning: 10 });
  const sale = app.repos.sales.listByUser('u1')[0];
  app.reconciliationService.reconcile(sale.id, 'approved'); // ₹10
  assert.throws(() => app.withdrawalService.initiate('u1', 2000), /exceeds/);
  app.close();
});

test('failed payout is credited back and can be retried (Q2)', () => {
  const { app } = freshApp();
  app.createSale({ userId: 'u1', brand: 'brand_1', earning: 100 });
  const sale = app.repos.sales.listByUser('u1')[0];
  app.reconciliationService.reconcile(sale.id, 'approved'); // ₹100

  const wd = app.withdrawalService.initiate('u1'); // whole balance
  assert.equal(app.withdrawalService.getBalancePaise('u1'), 0);

  const settle = app.withdrawalService.settle(wd.id, 'failed');
  assert.equal(settle.reversed, true);
  assert.equal(app.withdrawalService.getBalancePaise('u1'), 10000); // restored

  // Failed payout does not consume the daily quota -> retry works immediately.
  const retry = app.withdrawalService.initiate('u1');
  assert.equal(retry.status, 'initiated');
  app.close();
});

test('successful payout is NOT reversed and consumes the daily quota', () => {
  const { app } = freshApp();
  app.createSale({ userId: 'u1', brand: 'brand_1', earning: 100 });
  const sale = app.repos.sales.listByUser('u1')[0];
  app.reconciliationService.reconcile(sale.id, 'approved');

  const wd = app.withdrawalService.initiate('u1', 5000);
  app.withdrawalService.settle(wd.id, 'success');
  assert.equal(app.withdrawalService.getBalancePaise('u1'), 5000); // no reversal

  // Still blocked within 24h even though a success occurred.
  assert.throws(() => app.withdrawalService.initiate('u1', 1000), /24 hours/);
  app.close();
});

test('settle is idempotent (double failure -> single reversal)', () => {
  const { app } = freshApp();
  app.createSale({ userId: 'u1', brand: 'brand_1', earning: 100 });
  const sale = app.repos.sales.listByUser('u1')[0];
  app.reconciliationService.reconcile(sale.id, 'approved');
  const wd = app.withdrawalService.initiate('u1', 4000);

  app.withdrawalService.settle(wd.id, 'failed');
  // A second settle attempt on a terminal withdrawal is rejected by the FSM.
  assert.throws(() => app.withdrawalService.settle(wd.id, 'failed'), /cannot move/);
  assert.equal(app.withdrawalService.getBalancePaise('u1'), 10000); // credited once
  app.close();
});
