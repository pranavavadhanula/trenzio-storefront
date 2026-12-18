import test from 'node:test';
import assert from 'node:assert/strict';
import { orderTotalPaise, markCapturedPaymentOnce, processRazorpayWebhookEvent } from './paymentFlow.mjs';
import { hasAuthoritativeCapturedPayment } from './printrove.mjs';

test('whole-rupee checkout totals initialize exact integer paise', () => {
  assert.equal(orderTotalPaise(949), 94900);
  for (const total of [0, -1, 9.49, NaN, Infinity, Number.MAX_SAFE_INTEGER, '949']) {
    assert.throws(() => orderTotalPaise(total), RangeError);
  }
});

function recordingPool({ fail = false } = {}) {
  const statements = [];
  const pool = { async connect() { return {
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('INSERT INTO webhook_events')) return { rows: [{ id: 'event' }] };
      if (sql.trim().startsWith('UPDATE orders')) {
        if (fail) throw new Error('write failed');
        return { rows: [{ id: 'TRV-test' }] };
      }
      return { rows: [] };
    },
    release() {},
  }; } };
  return { pool, statements };
}
const event = {
  eventKey: 'event', eventType: 'payment.captured', eventPayload: {},
  payment: { orderId: 'order_test', paymentId: 'pay_test', status: 'captured', currency: 'INR', amount: 94900 },
};

test('callback and webhook write the same guarded captured financial fields', async () => {
  for (const webhook of [false, true]) {
    const { pool, statements } = recordingPool();
    if (webhook) await processRazorpayWebhookEvent({ pool, ...event });
    else await markCapturedPaymentOnce(pool, 'order_test', 'pay_test', 94900, 'INR');
    const update = statements.find(({ sql }) => sql.trim().startsWith('UPDATE orders'));
    assert.ok(update);
    for (const pattern of [/status = 'paid'/, /payment_status = 'captured'/, /total_paise = \$[34]/,
      /currency = 'INR'/, /razorpay_payment_id = \$2/, /paid_at = COALESCE/,
      /lifecycle_state = 'PAYMENT_VERIFIED'/, /total_inr::bigint \* 100 = \$[34]/,
      /refund_status = 'none'/, /refunded_paise = 0/]) assert.match(update.sql, pattern);
    assert.ok(update.params.includes(94900));
    assert.equal(statements.at(-1).sql, 'COMMIT');
  }
});

test('failed webhook update rolls back its event and can be retried', async () => {
  const failed = recordingPool({ fail: true });
  await assert.rejects(() => processRazorpayWebhookEvent({ pool: failed.pool, ...event }), /write failed/);
  assert.equal(failed.statements.at(-1).sql, 'ROLLBACK');
  const retry = recordingPool();
  assert.equal((await processRazorpayWebhookEvent({ pool: retry.pool, ...event })).orderId, 'TRV-test');
});

test('fulfilment rejects incomplete, refunded, mismatched and non-INR financial states', () => {
  const paid = { status: 'paid', payment_status: 'captured', lifecycle_state: 'PAYMENT_VERIFIED',
    refund_status: 'none', refunded_paise: '0', total_inr: 949, total_paise: '94900',
    currency: 'INR', paid_at: new Date(Date.now() - 1000), razorpay_order_id: 'order_test', razorpay_payment_id: 'pay_test' };
  assert.equal(hasAuthoritativeCapturedPayment(paid), true);
  for (const change of [{ payment_status: 'pending' }, { payment_status: 'failed' },
    { total_paise: 0 }, { total_paise: 94800 }, { currency: 'USD' },
    { refund_status: 'refunded' }, { refund_status: 'partial' }, { refunded_paise: 1 },
    { lifecycle_state: 'REFUND_PENDING' }, { paid_at: null }, { razorpay_payment_id: null },
    { razorpay_order_id: '' }]) assert.equal(hasAuthoritativeCapturedPayment({ ...paid, ...change }), false);
});

test('concurrent callback confirmations accept only one conditional paid transition', async () => {
  const { confirmCapturedPayment } = await import('./paymentFlow.mjs');
  let order = { id: 'TRV-test', razorpay_order_id: 'order_test', razorpay_payment_id: null,
    status: 'pending', payment_status: 'pending', lifecycle_state: 'PAYMENT_PENDING',
    refund_status: 'none', refunded_paise: 0, total_inr: 949, total_paise: 94900, currency: 'INR' };
  let writes = 0;
  const deps = {
    orderId: 'order_test', paymentId: 'pay_test', signature: 'test',
    verifySignature: () => true,
    fetchPayment: async () => ({ id: 'pay_test', order_id: 'order_test', status: 'captured', amount: 94900, currency: 'INR' }),
    getOrder: async () => ({ ...order }),
    markPaidOnce: async () => {
      if (order.status !== 'pending') return null;
      writes++;
      order = { ...order, status: 'paid', payment_status: 'captured', lifecycle_state: 'PAYMENT_VERIFIED',
        razorpay_payment_id: 'pay_test', paid_at: new Date() };
      return { ...order };
    },
  };
  const results = await Promise.all([confirmCapturedPayment(deps), confirmCapturedPayment(deps)]);
  assert.ok(results.every(result => result.ok));
  assert.equal(writes, 1);
  assert.equal(results.filter(result => result.duplicate).length, 1);
});
