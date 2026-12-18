import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOrderTotals, computeVerifiedCartTotals, findCoupon, matchesExpectedOrderTotal } from './pricing.mjs';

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

test('computeVerifiedCartTotals computes subtotal, threshold shipping, and coupon minSubtotal rules', () => {
  assert.deepEqual(computeVerifiedCartTotals([], 'TREVORI200'), {
    subtotalINR: 0,
    coupon: null,
    totals: { subtotalINR: 0, discountINR: 0, shippingINR: 150, totalINR: 150 },
  });

  const belowMin = computeVerifiedCartTotals(
    [{ unitPriceINR: 999, quantity: 1 }],
    'trevori200'
  );
  assert.equal(belowMin.coupon, null);
  assert.deepEqual(belowMin.totals, {
    subtotalINR: 999,
    discountINR: 0,
    shippingINR: 150,
    totalINR: 1149,
  });

  const meetsFlat = computeVerifiedCartTotals(
    [{ unitPriceINR: 500, quantity: 2 }],
    ' TREVORI200 '
  );
  assert.equal(meetsFlat.coupon?.code, 'TREVORI200');
  assert.deepEqual(meetsFlat.totals, {
    subtotalINR: 1000,
    discountINR: 200,
    shippingINR: 150,
    totalINR: 950,
  });

  const freeShipPercent = computeVerifiedCartTotals(
    [{ unitPriceINR: 1200, quantity: 2 }],
    'TREVORI15'
  );
  assert.equal(freeShipPercent.coupon?.code, 'TREVORI15');
  assert.deepEqual(freeShipPercent.totals, {
    subtotalINR: 2400,
    discountINR: 360,
    shippingINR: 0,
    totalINR: 2040,
  });

  const unknownCoupon = computeVerifiedCartTotals(
    [{ unitPriceINR: 1299, quantity: 1 }],
    'DOESNOTEXIST'
  );
  assert.equal(unknownCoupon.coupon, null);
  assert.deepEqual(unknownCoupon.totals, {
    subtotalINR: 1299,
    discountINR: 0,
    shippingINR: 150,
    totalINR: 1449,
  });
});
