import test from 'node:test';
import assert from 'node:assert/strict';
import { getTrustedShopifyBuyerIp, isSafeShopifyBuyerIp } from './shopifyBuyerIp.mjs';

test('Vercel buyer IP uses the platform header and ignores caller forwarding headers', (t) => {
  const previousVercel = process.env.VERCEL;
  const previousEnv = process.env.VERCEL_ENV;
  process.env.VERCEL = '1';
  process.env.VERCEL_ENV = 'preview';
  t.after(() => {
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousEnv;
  });

  assert.equal(getTrustedShopifyBuyerIp({
    headers: {
      'x-vercel-forwarded-for': '8.8.8.8',
      'x-forwarded-for': '1.1.1.1',
      'x-real-ip': '9.9.9.9',
    },
  }), '8.8.8.8');
});

test('Vercel buyer IP fails closed if the trusted platform header is missing', (t) => {
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  t.after(() => {
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  });
  assert.throws(() => getTrustedShopifyBuyerIp({
    headers: { 'x-forwarded-for': '8.8.8.8', 'x-real-ip': '9.9.9.9' },
    socket: { remoteAddress: '4.4.4.4' },
  }), { code: 'SHOPIFY_BUYER_IP_UNAVAILABLE', status: 503 });
});

test('buyer IP validation rejects malformed and non-public addresses', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.2', '169.254.1.2', '::1', 'fe80::1', 'fc00::1', 'not-an-ip']) {
    assert.equal(isSafeShopifyBuyerIp(address), false, address);
  }
  assert.equal(isSafeShopifyBuyerIp('8.8.8.8'), true);
  assert.equal(isSafeShopifyBuyerIp('2606:4700:4700::1111'), true);
});
