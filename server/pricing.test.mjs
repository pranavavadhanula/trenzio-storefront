import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOrderTotals, findCoupon, matchesExpectedOrderTotal } from './pricing.mjs';

test('server computes shipping and final INR amount from the resolved subtotal', () => {
  assert.deepEqual(computeOrderTotals(1299, null), {
    subtotalINR: 1299,
    discountINR: 0,
    shippingINR: 150,
    totalINR: 1449,
  });
  assert.deepEqual(computeOrderTotals(2000, null), {
    subtotalINR: 2000,
    discountINR: 0,
    shippingINR: 0,
    totalINR: 2000,
  });
});

test('server applies only configured coupons with their configured thresholds', () => {
  assert.equal(findCoupon('TREVORI200', 999), null);
  assert.deepEqual(computeOrderTotals(1000, findCoupon('TREVORI200', 1000)), {
    subtotalINR: 1000,
    discountINR: 200,
    shippingINR: 150,
    totalINR: 950,
  });
});

test('checkout total confirmation rejects stale or malformed frontend totals', () => {
  assert.equal(matchesExpectedOrderTotal(1449, 1449), true);
  assert.equal(matchesExpectedOrderTotal(1448, 1449), false);
  assert.equal(matchesExpectedOrderTotal(undefined, 1449), false);
  assert.equal(matchesExpectedOrderTotal('1449.5', 1449), false);
});
