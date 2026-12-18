import test from 'node:test';
import assert from 'node:assert/strict';
import { markCapturedPaymentOnce, processRazorpayWebhookEvent } from './paymentFlow.mjs';

function createTransactionalPool({ failOrderUpdate = false, unmatchedOrderUpdate = false, alreadyPaid = false } = {}) {
  const state = {
    events: new Map(),
    orderStatus: alreadyPaid ? 'paid' : 'pending',
    paymentId: alreadyPaid ? 'pay_1' : null,
    updateAttempts: 0,
    commits: 0,
    rollbacks: 0,
    releases: 0,
    failOrderUpdate,
    unmatchedOrderUpdate,
  };

  return {
    state,
    async connect() {
      let snapshot = null;
      return {
        async query(sql, params = []) {
          const statement = sql.trim();
          if (statement === 'BEGIN') {
            snapshot = {
              events: new Map(state.events),
              orderStatus: state.orderStatus,
              paymentId: state.paymentId,
            };
            return { rows: [] };
          }
          if (statement.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };
          if (statement.startsWith('SELECT id FROM webhook_events')) return { rows: [] };
          if (statement.startsWith('INSERT INTO webhook_events')) {
            const [eventKey, eventType, payload] = params;
            if (state.events.has(eventKey)) return { rows: [] };
            state.events.set(eventKey, { eventType, payload });
            return { rows: [{ id: eventKey }] };
          }
          if (statement.startsWith('UPDATE orders')) {
            state.updateAttempts += 1;
            if (state.failOrderUpdate) throw new Error('simulated order update failure');
            if (state.unmatchedOrderUpdate || state.orderStatus !== 'pending') return { rows: [] };
            state.orderStatus = 'paid';
            state.paymentId = params[1];
            return { rows: [{ id: 'TRV-order-1' }] };
          }
          if (statement.startsWith('SELECT id, status, razorpay_payment_id')) {
            return state.orderStatus === 'paid'
              ? { rows: [{ id: 'TRV-order-1', status: state.orderStatus, razorpay_payment_id: state.paymentId,
                total_inr: 1250, total_paise: 125000, currency: 'INR', payment_status: 'captured', lifecycle_state: 'PAYMENT_VERIFIED', refund_status: 'none', refunded_paise: 0, paid_at: new Date() }] }
              : { rows: [] };
          }
          if (statement === 'COMMIT') {
            snapshot = null;
            state.commits += 1;
            return { rows: [] };
          }
          if (statement === 'ROLLBACK') {
            if (snapshot) {
              state.events = new Map(snapshot.events);
              state.orderStatus = snapshot.orderStatus;
              state.paymentId = snapshot.paymentId;
            }
            snapshot = null;
            state.rollbacks += 1;
            return { rows: [] };
          }
          throw new Error(`Unexpected SQL in test transaction: ${statement}`);
        },
        release() { state.releases += 1; },
      };
    },
  };
}

const event = {
  eventKey: 'razorpay:acct:payment.captured:order_1:pay_1',
  eventType: 'payment.captured',
  eventPayload: { event: 'payment.captured', id: 'evt_1' },
  payment: {
    orderId: 'order_1',
    paymentId: 'pay_1',
    status: 'captured',
    currency: 'INR',
    amount: 125000,
  },
};

test('Razorpay captured webhook atomically commits its event and paid-order update', async () => {
  const pool = createTransactionalPool();
  const result = await processRazorpayWebhookEvent({ pool, ...event });

  assert.deepEqual(result, { duplicate: false, orderId: 'TRV-order-1' });
  assert.equal(pool.state.events.size, 1);
  assert.equal(pool.state.orderStatus, 'paid');
  assert.equal(pool.state.paymentId, 'pay_1');
  assert.equal(pool.state.commits, 1);
  assert.equal(pool.state.rollbacks, 0);
  assert.equal(pool.state.releases, 1);
});

test('duplicate Razorpay webhook delivery does not repeat the order update', async () => {
  const pool = createTransactionalPool();
  await processRazorpayWebhookEvent({ pool, ...event });
  const duplicate = await processRazorpayWebhookEvent({ pool, ...event });

  assert.deepEqual(duplicate, { duplicate: true, orderId: null });
  assert.equal(pool.state.updateAttempts, 1);
  assert.equal(pool.state.events.size, 1);
  assert.equal(pool.state.commits, 2);
});

test('failed captured-order update rolls back the webhook deduplication record', async () => {
  const pool = createTransactionalPool({ failOrderUpdate: true });

  await assert.rejects(
    () => processRazorpayWebhookEvent({ pool, ...event }),
    /simulated order update failure/
  );

  assert.equal(pool.state.events.size, 0);
  assert.equal(pool.state.orderStatus, 'pending');
  assert.equal(pool.state.rollbacks, 1);
  assert.equal(pool.state.commits, 0);
  assert.equal(pool.state.releases, 1);
});

test('Razorpay can retry the same webhook after a rolled-back order update', async () => {
  const pool = createTransactionalPool({ failOrderUpdate: true });
  await assert.rejects(() => processRazorpayWebhookEvent({ pool, ...event }), /simulated order update failure/);

  pool.state.failOrderUpdate = false;
  const retry = await processRazorpayWebhookEvent({ pool, ...event });

  assert.deepEqual(retry, { duplicate: false, orderId: 'TRV-order-1' });
  assert.equal(pool.state.events.size, 1);
  assert.equal(pool.state.orderStatus, 'paid');
  assert.equal(pool.state.paymentId, 'pay_1');
  assert.equal(pool.state.updateAttempts, 2);
  assert.equal(pool.state.rollbacks, 1);
  assert.equal(pool.state.commits, 1);
});

test('distinct captured webhook for the same persisted payment remains idempotent', async () => {
  const pool = createTransactionalPool({ alreadyPaid: true });
  const result = await processRazorpayWebhookEvent({
    pool,
    ...event,
    eventKey: 'razorpay:acct:payment.captured:order_1:pay_1:second-delivery-id',
  });

  assert.deepEqual(result, { duplicate: false, orderId: 'TRV-order-1' });
  assert.equal(pool.state.orderStatus, 'paid');
  assert.equal(pool.state.paymentId, 'pay_1');
  assert.equal(pool.state.events.size, 1);
  assert.equal(pool.state.commits, 1);
});

test('captured event with no applicable order rolls back dedup state for retry', async () => {
  const pool = createTransactionalPool({ unmatchedOrderUpdate: true });

  await assert.rejects(
    () => processRazorpayWebhookEvent({ pool, ...event }),
    (error) => error.code === 'RAZORPAY_WEBHOOK_RETRYABLE'
  );

  assert.equal(pool.state.events.size, 0);
  assert.equal(pool.state.orderStatus, 'pending');
  assert.equal(pool.state.rollbacks, 1);
  assert.equal(pool.state.commits, 0);
});

test('incomplete captured event rolls back instead of being deduplicated as processed', async () => {
  const pool = createTransactionalPool();

  await assert.rejects(
    () => processRazorpayWebhookEvent({
      pool,
      ...event,
      payment: { ...event.payment, status: 'authorized' },
    }),
    (error) => error.code === 'RAZORPAY_WEBHOOK_RETRYABLE'
  );

  assert.equal(pool.state.events.size, 0);
  assert.equal(pool.state.orderStatus, 'pending');
  assert.equal(pool.state.rollbacks, 1);
  assert.equal(pool.state.commits, 0);
});

test('captured events with refund evidence roll back', async () => {
  for (const payment of [{ ...event.payment, amountRefunded: 1 }, { ...event.payment, refundStatus: 'partial' }]) {
    const pool = createTransactionalPool();
    await assert.rejects(() => processRazorpayWebhookEvent({ pool, ...event, payment }), /incomplete/);
    assert.equal(pool.state.events.size, 0);
    assert.equal(pool.state.orderStatus, 'pending');
  }
});

test('refund events persist and hold the order in the same transaction', async () => {
  const statements = [];
  const pool = { async connect() { return {
    async query(sql) {
      statements.push(sql);
      if (sql.includes('INSERT INTO webhook_events')) return { rows: [{ id: 'refund-event' }] };
      if (sql.includes('SELECT id, total_paise, currency FROM orders')) return { rows: [{ id:'order',total_paise:1000,currency:'INR' }] };
      if (sql.includes('sum(amount_paise)')) return { rows: [{processed:'100'}] };
      return { rows: [] };
    },
    release() {},
  }; } };
  const result = await processRazorpayWebhookEvent({
    pool, eventKey: 'refund-event', eventType: 'refund.processed', eventPayload: {},
    payment: { refundPaymentId:'pay_1', refundId:'rfnd_1', refundAmount:100, refundCurrency:'INR' },
  });
  assert.equal(result.orderId, null);
  assert.ok(statements.some(sql => sql.includes('INSERT INTO refunds')));
  assert.ok(statements.some(sql => sql.includes('refunded_paise=$4')));
  assert.equal(statements.at(-1), 'COMMIT');
});

test('a recorded refund prevents callback and webhook capture after out-of-order delivery', async () => {
  for (const callback of [false, true]) {
    const statements = [];
    const pool = { async connect() { return {
      async query(sql) {
        statements.push(sql);
        if (sql.includes('INSERT INTO webhook_events')) return { rows: [{ id: 'event' }] };
        if (sql.includes('SELECT id FROM webhook_events')) return { rows: [{ id: 'refund' }] };
        return { rows: [] };
      },
      release() {},
    }; } };
    if (callback) assert.equal(await markCapturedPaymentOnce(pool, 'order_1', 'pay_1', 125000, 'INR'), null);
    else await assert.rejects(() => processRazorpayWebhookEvent({ pool, ...event }), /refund/);
    assert.ok(statements.some(sql => sql.includes('pg_advisory_xact_lock')));
    assert.ok(statements.includes('ROLLBACK'));
    assert.equal(statements.some(sql => sql.includes('UPDATE orders')), false);
  }
});
