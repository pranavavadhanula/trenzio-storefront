import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import crypto from 'node:crypto';
import { readRawWebhookBody } from './rawWebhookBody.mjs';
import { handleApiRequest } from './apiRouter.mjs';

test('webhook preserves original bytes without accessing a lazy body getter', async () => {
  const original = Buffer.from('{ "event": "payment.captured", "text": "₹" }\n');
  const req = Readable.from([original.subarray(0, 8), original.subarray(8)]);
  Object.defineProperty(req, 'body', { get() { throw new Error('body accessed'); } });
  const received = await readRawWebhookBody(req, 1024);
  assert.deepEqual(received, original);
  const sign = bytes => crypto.createHmac('sha256', 'synthetic-test-key').update(bytes).digest('hex');
  assert.equal(sign(received), sign(original));
  assert.notEqual(sign(received), sign(Buffer.from(JSON.stringify(JSON.parse(original)))));
});

test('IncomingMessage preserves binary chunks without touching the body getter', async () => {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  Object.defineProperty(req, 'body', { get() { throw new Error('body accessed'); } });
  const original = Buffer.from([0x7b, 0xe2, 0x82, 0xb9, 0x7d]);
  const reading = readRawWebhookBody(req, 100);
  req.push(original.subarray(0, 2));
  req.push(original.subarray(2));
  req.push(null);
  assert.deepEqual(await reading, original);
  socket.destroy();
});

test('webhook rejects empty, ended, oversized and failed streams', async () => {
  await assert.rejects(readRawWebhookBody(Readable.from([]), 100), /Empty/);
  await assert.rejects(readRawWebhookBody(Readable.from([Buffer.alloc(101)]), 100), /too large/);
  const ended = Readable.from(['x']);
  for await (const _ of ended) { /* drain */ }
  await assert.rejects(readRawWebhookBody(ended, 100), /unavailable/);
  const broken = new Readable({ read() { this.destroy(new Error('synthetic')); } });
  await assert.rejects(readRawWebhookBody(broken, 100), /unavailable/);
});

test('mock requests accept original bytes but never reserialize objects', async () => {
  assert.deepEqual(await readRawWebhookBody({ body: '{ }' }, 10), Buffer.from('{ }'));
  await assert.rejects(readRawWebhookBody({ body: {} }, 10), /Original webhook body/);
});

test('raw body limit counts bytes and accepts the exact limit', async () => {
  const body = Buffer.from('₹');
  assert.deepEqual(await readRawWebhookBody(Readable.from([body]), body.length), body);
  await assert.rejects(readRawWebhookBody(Readable.from([body]), body.length - 1), /too large/);
  await assert.rejects(readRawWebhookBody({ body }, body.length - 1), /too large/);
});

test('aborted and prematurely closed webhook streams fail closed', async () => {
  for (const signal of ['aborted', 'close']) {
    const req = new Readable({ read() {} });
    const reading = readRawWebhookBody(req, 100);
    req.emit(signal);
    await assert.rejects(reading, /unavailable/);
    req.destroy();
  }
});

test('route rejects a modified body signed with the original bytes', async () => {
  const previousEnv = process.env.VERCEL_ENV;
  const previousSecret = process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET;
  try {
    process.env.VERCEL_ENV = 'preview';
    process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET = 'synthetic-webhook-key';
    const original = Buffer.from('{ "event": "payment.captured" }');
    const signature = crypto.createHmac('sha256', 'synthetic-webhook-key').update(original).digest('hex');
    const req = Readable.from([Buffer.from('{"event":"payment.captured"}')]);
    req.url = '/api/webhooks/razorpay'; req.method = 'POST';
    req.headers = { 'x-razorpay-signature': signature };
    const res = { setHeader() {}, end() {} };
    await handleApiRequest(req, res);
    assert.equal(res.statusCode, 401);
  } finally {
    if (previousEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = previousEnv;
    if (previousSecret === undefined) delete process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET; else process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET = previousSecret;
  }
});

test('webhook rejects bad signatures and malformed signed JSON before storage', async () => {
  const previousEnv = process.env.VERCEL_ENV;
  const previousSecret = process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET;
  try {
    process.env.VERCEL_ENV = 'preview';
    process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET = 'synthetic-webhook-key';
    const body = Buffer.from('{ malformed');
    const valid = crypto.createHmac('sha256', 'synthetic-webhook-key').update(body).digest('hex');
    for (const [signature, status] of [['', 401], ['invalid', 401], [valid, 400]]) {
      const req = Readable.from([body]);
      req.url = '/api/webhooks/razorpay'; req.method = 'POST';
      req.headers = { 'x-razorpay-signature': signature };
      const res = { setHeader() {}, end() {} };
      await handleApiRequest(req, res);
      assert.equal(res.statusCode, status);
    }
  } finally {
    if (previousEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = previousEnv;
    if (previousSecret === undefined) delete process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET; else process.env.PREVIEW_RAZORPAY_WEBHOOK_SECRET = previousSecret;
  }
});
