'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

/**
 * These tests prove the idempotency GUARANTEE rather than just the happy path:
 * no matter how many times the advance job runs, each sale is advanced exactly
 * once. The guarantee comes from UNIQUE(advance_payouts.sale_id), so it holds
 * regardless of ordering or retries.
 */

test('running the advance job many times advances each sale exactly once', () => {
  const app = createApp({ dbFile: ':memory:' });

  const N = 50;
  for (let i = 0; i < N; i++) {
    app.createSale({ userId: 'u1', brand: 'brand_1', earning: 40 }); // advance = ₹4 each
  }

  // Run the job 10 times — simulating repeated / retried job executions.
  let totalPaidAcrossRuns = 0;
  for (let run = 0; run < 10; run++) {
    totalPaidAcrossRuns += app.advancePayoutService.run({ userId: 'u1' }).paid.length;
  }

  // Only the first run pays; the rest are no-ops.
  assert.equal(totalPaidAcrossRuns, N);

  // Exactly one advance row per sale, each ₹4.
  const sales = app.repos.sales.listByUser('u1');
  for (const s of sales) {
    const adv = app.repos.advancePayouts.getBySale(s.id);
    assert.ok(adv, 'every sale has an advance');
    assert.equal(adv.amount_paise, 400);
  }
  const advCount = app.repos.db
    .prepare('SELECT COUNT(*) c FROM advance_payouts WHERE user_id = ?')
    .get('u1').c;
  assert.equal(advCount, N);

  app.close();
});

test('the unique constraint itself rejects a duplicate advance for a sale', () => {
  const app = createApp({ dbFile: ':memory:' });
  const sale = app.createSale({ userId: 'u1', brand: 'brand_1', earning: 40 });

  const first = app.repos.advancePayouts.insertIfAbsent({
    saleId: sale.id,
    userId: 'u1',
    amountPaise: 400,
  });
  const second = app.repos.advancePayouts.insertIfAbsent({
    saleId: sale.id,
    userId: 'u1',
    amountPaise: 400,
  });

  assert.equal(first.inserted, true);
  assert.equal(second.inserted, false); // duplicate silently ignored
  app.close();
});

test('a duplicate ledger idempotency_key never double-posts', () => {
  const app = createApp({ dbFile: ':memory:' });
  app.repos.users.upsert('u1');

  const key = 'sale:xyz:final_approved';
  const a = app.repos.ledger.append({ userId: 'u1', type: 'final_approved', amountPaise: 3600, idempotencyKey: key });
  const b = app.repos.ledger.append({ userId: 'u1', type: 'final_approved', amountPaise: 3600, idempotencyKey: key });

  assert.equal(a.inserted, true);
  assert.equal(b.inserted, false);
  assert.equal(app.repos.ledger.balancePaise('u1'), 3600); // credited once, not twice
  app.close();
});
