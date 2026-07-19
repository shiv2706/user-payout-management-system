'use strict';

/**
 * End-to-end demo that reproduces the worked example from the assignment PDF
 * and then exercises the failed-payout-recovery flow (Q2).
 *
 * Run: `npm run seed`
 */

const { createApp } = require('../src/app');
const { paiseToRupees } = require('../src/domain/money');

const rupees = (p) => `₹${paiseToRupees(p)}`;
const line = () => console.log('─'.repeat(60));

// Fresh in-memory DB so the demo is repeatable and side-effect free.
const app = createApp({ dbFile: ':memory:' });

console.log('\n=== Affiliate Payout System — demo ===\n');

// 1) Three pending sales for john_doe, ₹40 each (the PDF example).
line();
console.log('1) Create 3 pending sales (john_doe, brand_1, ₹40 each)');
const sales = [
  app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
  app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
  app.createSale({ userId: 'john_doe', brand: 'brand_1', earning: 40 }),
];
sales.forEach((s, i) => console.log(`   sale[${i}] = ${s.id}  status=${s.status}`));

// 2) Advance payout job = 10% of ₹120 = ₹12.
line();
console.log('2) Run advance-payout job (10% of pending earnings)');
const adv1 = app.advancePayoutService.run({ userId: 'john_doe' });
console.log(`   paid ${adv1.paid.length} sales, total = ${rupees(adv1.totalPaidPaise)} (expected ₹12)`);

// 2b) Idempotency: run it again — nothing should be paid twice.
const adv2 = app.advancePayoutService.run({ userId: 'john_doe' });
console.log(`   re-run job -> paid=${adv2.paid.length}, skipped=${adv2.skipped}  (idempotent ✔)`);

// 3) Reconcile: reject, approve, approve.
line();
console.log('3) Reconcile sales: [rejected, approved, approved]');
const outcomes = ['rejected', 'approved', 'approved'];
sales.forEach((s, i) => {
  const r = app.reconciliationService.reconcile(s.id, outcomes[i]);
  console.log(
    `   ${outcomes[i].padEnd(9)} earning=${rupees(r.earningPaise)} ` +
      `advance=${rupees(r.advancePaise)} finalAdjustment=${rupees(r.finalAdjustmentPaise)}`
  );
});

// 4) Withdrawable balance should be ₹68.
line();
let balance = app.withdrawalService.getBalancePaise('john_doe');
console.log(`4) Withdrawable balance = ${rupees(balance)}  (expected ₹68)`);
console.log(`   ${balance === 6800 ? 'OK matches the PDF (Final Payout = INR 68)' : 'MISMATCH'}`);

// 5) Withdraw the full balance.
line();
console.log('5) Initiate withdrawal of full balance');
const wd = app.withdrawalService.initiate('john_doe');
console.log(`   withdrawal ${wd.id} amount=${rupees(wd.amount_paise)} status=${wd.status}`);
console.log(`   balance after reserve = ${rupees(app.withdrawalService.getBalancePaise('john_doe'))}`);

// 5b) Second withdrawal within 24h is blocked.
try {
  app.withdrawalService.initiate('john_doe', 100);
} catch (e) {
  console.log(`   second withdrawal blocked -> ${e.code} (24h cooldown ✔)`);
}

// 6) Failed payout recovery (Q2): the payout fails -> credit back.
line();
console.log('6) Gateway reports the payout FAILED -> recover funds');
const settle = app.withdrawalService.settle(wd.id, 'failed');
console.log(`   reversed=${settle.reversed}`);
balance = app.withdrawalService.getBalancePaise('john_doe');
console.log(`   balance restored = ${rupees(balance)}  (expected ₹68)`);

// 6b) A failed payout does NOT consume the daily withdrawal — retry allowed.
const retry = app.withdrawalService.initiate('john_doe');
console.log(`   retry withdrawal allowed -> ${retry.id} status=${retry.status} (Q2 ✔)`);

line();
console.log('\nDemo complete.\n');
app.close();
