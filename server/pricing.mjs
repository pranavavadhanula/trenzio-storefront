/**
 * Server-side order pricing.
 *
 * This mirrors src/data/coupons.ts so the amount charged by Razorpay is
 * recomputed on the server instead of trusting the browser. Keep the coupon
 * table in sync when promotional codes change.
 */

export const FREE_SHIPPING_THRESHOLD_INR = 2000;
export const SHIPPING_FEE_INR = 150;

const VALID_COUPONS = {
  TREVORI15: { code: 'TREVORI15', type: 'percent', value: 15 },
  VIP15: { code: 'VIP15', type: 'percent', value: 15 },
  'TREVORI-VIP-NOIR': { code: 'TREVORI-VIP-NOIR', type: 'percent', value: 15 },
  TREVORI200: { code: 'TREVORI200', type: 'flat', value: 200, minSubtotal: 1000 },
  WINTER200: { code: 'WINTER200', type: 'flat', value: 200, minSubtotal: 1000 },
  TREVORI500: { code: 'TREVORI500', type: 'flat', value: 500, minSubtotal: 2000 },
  WINTER500: { code: 'WINTER500', type: 'flat', value: 500, minSubtotal: 2000 },
  PREPAID100: { code: 'PREPAID100', type: 'flat', value: 100, minSubtotal: 1499 },
};

export function findCoupon(code, subtotalINR = 0) {
  if (!code) return null;

  const coupon = VALID_COUPONS[String(code).trim().toUpperCase()];
  if (!coupon) return null;
  if (coupon.minSubtotal && subtotalINR < coupon.minSubtotal) return null;

  return coupon;
}

export function computeDiscountINR(subtotalINR, coupon) {
  if (!coupon || subtotalINR <= 0) return 0;
  if (coupon.type === 'percent') return Math.round((subtotalINR * coupon.value) / 100);
  return Math.min(subtotalINR, coupon.value);
}

export function computeOrderTotals(subtotalINR, coupon) {
  const safeSubtotal = Math.max(0, Math.round(Number(subtotalINR) || 0));
  const discountINR = computeDiscountINR(safeSubtotal, coupon);
  const shippingINR = safeSubtotal >= FREE_SHIPPING_THRESHOLD_INR ? 0 : SHIPPING_FEE_INR;
  const totalINR = Math.max(0, safeSubtotal - discountINR + shippingINR);

  return { subtotalINR: safeSubtotal, discountINR, shippingINR, totalINR };
}

export function computeVerifiedCartTotals(items = [], couponCode = '') {
  const subtotalINR = (Array.isArray(items) ? items : []).reduce(
    (sum, item) => sum + Number(item?.unitPriceINR || 0) * Number(item?.quantity || 0),
    0
  );
  const normalizedCode = couponCode ? String(couponCode).trim().toUpperCase() : '';
  const coupon = normalizedCode ? findCoupon(normalizedCode, subtotalINR) : null;
  const totals = computeOrderTotals(subtotalINR, coupon);

  return { subtotalINR, coupon, totals };
}

export function matchesExpectedOrderTotal(expectedTotalINR, authoritativeTotalINR) {
  const expected = Number(expectedTotalINR);
  return Number.isSafeInteger(expected) && expected === authoritativeTotalINR;
}
