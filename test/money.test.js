'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rupeesToPaise, paiseToRupees, computeAdvance } = require('../src/domain/money');

test('rupeesToPaise / paiseToRupees round-trip', () => {
  assert.equal(rupeesToPaise(40), 4000);
  assert.equal(rupeesToPaise(0.1), 10);
  assert.equal(paiseToRupees(6800), 68);
});

test('rupeesToPaise avoids float error (0.1 + 0.2 problem)', () => {
  // 40.1 * 100 in float is 4009.9999... ; we must land on 4010.
  assert.equal(rupeesToPaise(40.1), 4010);
});

test('computeAdvance is 10% floored to the paise', () => {
  assert.equal(computeAdvance(4000), 400); // ₹40 -> ₹4
  assert.equal(computeAdvance(4005), 400); // 400.5 paise floored down
  assert.equal(computeAdvance(0), 0);
});

test('computeAdvance rejects negative and non-integer', () => {
  assert.throws(() => computeAdvance(-1));
  assert.throws(() => computeAdvance(10.5));
});
