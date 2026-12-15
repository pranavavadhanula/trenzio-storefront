import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createRazorpayOrder,
  getRazorpayPublicKeyId,
  getRazorpayWebhookSecret,
  toAmountPaise,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from './razorpay.mjs';

const ENV_KEYS = [
  'VERCEL_ENV',
  'PREVIEW_RAZORPAY_KEY_ID',
  'PREVIEW_RAZORPAY_KEY_SECRET',
  'PREVIEW_RAZORPAY_WEBHOOK_SECRET',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
];

function isolateEnv(t, values = {}) {
  const previous = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('Preview credentials fail closed instead of falling back to standard credentials', async (t) => {
  isolateEnv(t, {
    VERCEL_ENV: 'preview',
    RAZORPAY_KEY_ID: 'production-key-id-placeholder',
    RAZORPAY_KEY_SECRET: 'production-key-secret-placeholder',
  });

  await assert.rejects(
    () => createRazorpayOrder({ amountINR: 1234, currency: 'INR' }),
    (error) => error.name === 'RazorpayConfigError'
  );
});

test('Preview refuses a live-mode key even when it is in Preview-scoped variables', async (t) => {
  isolateEnv(t, {
    VERCEL_ENV: 'preview',
    PREVIEW_RAZORPAY_KEY_ID: 'rzp_live_misconfigured_id',
    PREVIEW_RAZORPAY_KEY_SECRET: 'preview-test-secret-placeholder',
  });

  await assert.rejects(
    () => createRazorpayOrder({ amountINR: 1234, currency: 'INR' }),
    (error) => error.name === 'RazorpayConfigError' && /Test Mode/.test(error.message)
  );
});

test('Preview Test Mode credentials create an INR order through a mocked Razorpay response', async (t) => {
  isolateEnv(t, {
    VERCEL_ENV: 'preview',
    PREVIEW_RAZORPAY_KEY_ID: 'rzp_test_preview_id',
    PREVIEW_RAZORPAY_KEY_SECRET: 'preview-test-secret-placeholder',
    RAZORPAY_KEY_ID: 'production-key-id-placeholder',
    RAZORPAY_KEY_SECRET: 'production-key-secret-placeholder',
  });

  const originalFetch = globalThis.fetch;
  let requestUrl = '';
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = String(url);
    requestOptions = options;
    return new Response(JSON.stringify({ id: 'order_test_preview', amount: 123450, currency: 'INR' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const order = await createRazorpayOrder({ amountINR: 1234.5, currency: 'INR', notes: { mode: 'test' } });
  assert.equal(requestUrl, 'https://api.razorpay.com/v1/orders');
  assert.equal(JSON.parse(requestOptions.body).amount, 123450);
  assert.equal(JSON.parse(requestOptions.body).currency, 'INR');
  assert.equal(requestOptions.headers.Authorization, `Basic ${Buffer.from('rzp_test_preview_id:preview-test-secret-placeholder').toString('base64')}`);
  assert.deepEqual(order, {
    orderId: 'order_test_preview',
    amount: 123450,
    currency: 'INR',
    keyId: 'rzp_test_preview_id',
  });
  assert.equal(getRazorpayPublicKeyId(), 'rzp_test_preview_id');
});

test('Preview payment signature accepts the matching order and payment and rejects a bad signature', (t) => {
  isolateEnv(t, {
    VERCEL_ENV: 'preview',
    PREVIEW_RAZORPAY_KEY_ID: 'rzp_test_preview_id',
    PREVIEW_RAZORPAY_KEY_SECRET: 'preview-test-secret-placeholder',
    RAZORPAY_KEY_ID: 'production-key-id-placeholder',
    RAZORPAY_KEY_SECRET: 'production-key-secret-placeholder',
  });
  const orderId = 'order_test_preview';
  const paymentId = 'pay_test_preview';
  const signature = crypto.createHmac('sha256', process.env.PREVIEW_RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`).digest('hex');

  assert.equal(verifyRazorpayPaymentSignature({ orderId, paymentId, signature }), true);
  assert.equal(verifyRazorpayPaymentSignature({ orderId, paymentId, signature: 'bad-signature' }), false);
});

test('Preview webhook verification uses only the Preview webhook secret', (t) => {
  isolateEnv(t, {
    VERCEL_ENV: 'preview',
    PREVIEW_RAZORPAY_WEBHOOK_SECRET: 'preview-webhook-secret-placeholder',
    RAZORPAY_WEBHOOK_SECRET: 'production-webhook-secret-placeholder',
  });
  const body = JSON.stringify({ event: 'payment.captured', id: 'evt_test_preview' });
  const signature = crypto.createHmac('sha256', process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');

  assert.equal(getRazorpayWebhookSecret(), 'preview-webhook-secret-placeholder');
  assert.equal(verifyRazorpayWebhookSignature(body, signature), true);
  assert.equal(verifyRazorpayWebhookSignature(body, 'invalid'), false);
});

test('amount conversion rounds to paise and rejects invalid and under-minimum amounts', () => {
  assert.equal(toAmountPaise(1234.5), 123450);
  assert.throws(() => toAmountPaise(0.99), /Minimum payable amount/);
  assert.throws(() => toAmountPaise(Number.NaN), /valid payable amount/);
});
