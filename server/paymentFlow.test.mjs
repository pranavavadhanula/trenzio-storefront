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

  assert.deepEqual(result, { duplicate: false, orderId: 'TRV-order-1', captureApplied: true });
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

  assert.deepEqual(retry, { duplicate: false, orderId: 'TRV-order-1', captureApplied: true });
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

  assert.deepEqual(result, { duplicate: false, orderId: 'TRV-order-1', captureApplied: false });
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

test('webhook capture rejects coercible but malformed financial evidence', async () => {
  for (const fields of [{amount: [125000]}, {amount: '125000'}, {amountRefunded: false}]) {
    const pool = createTransactionalPool();
    await assert.rejects(() => processRazorpayWebhookEvent({
      pool, ...event, payment: {...event.payment, ...fields},
    }), /incomplete/);
    assert.equal(pool.state.updateAttempts, 0);
    assert.equal(pool.state.events.size, 0);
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

test('webhook handoff occurs only after the first committed capture, including callback-first replay', async () => {
  const { handoffCapturedPayment } = await import('./paymentFlow.mjs');
  const pool = createTransactionalPool();
  const handoffs = [];
  const submit = async id => { handoffs.push([id, pool.state.commits]); };
  for (const key of [event.eventKey, event.eventKey, 'another-delivery']) {
    const processed = await processRazorpayWebhookEvent({ pool, ...event, eventKey: key });
    await handoffCapturedPayment(processed, submit, 'production');
  }
  const callbackFirst = await processRazorpayWebhookEvent({pool: createTransactionalPool({alreadyPaid:true}), ...event});
  await handoffCapturedPayment(callbackFirst, submit, 'production');
  assert.deepEqual(handoffs, [['TRV-order-1', 1]]);
});

test('successful browser verification hands off once and failed or unresolved payments never hand off', async () => {
  const { confirmCapturedPayment, handoffCapturedPayment } = await import('./paymentFlow.mjs');
  const calls = [];
  const submit = async id => { calls.push(id); };
  const order = { id: 'TRV-synthetic', status: 'pending', payment_status: 'pending', lifecycle_state: 'PAYMENT_PENDING',
    total_inr: 1250, total_paise: 125000, currency: 'INR', razorpay_order_id: 'order_1',
    refund_status: 'none', refunded_paise: 0 };
  const deps = {
    orderId: 'order_1', paymentId: 'pay_1', verifySignature: () => true,
    fetchPayment: async () => ({id:'pay_1', order_id:'order_1', amount:125000, currency:'INR', status:'captured'}),
    getOrder: async () => ({...order}),
    markPaidOnce: async () => Object.assign(order, { status:'paid', payment_status:'captured',
      lifecycle_state:'PAYMENT_VERIFIED', paid_at: new Date(), razorpay_payment_id:'pay_1' }),
  };
  const verified = await confirmCapturedPayment(deps);
  await handoffCapturedPayment(verified, submit, 'preview');
  await handoffCapturedPayment(verified, submit, 'production');
  await handoffCapturedPayment(await confirmCapturedPayment(deps), submit, 'production');
  const failed = await confirmCapturedPayment({...deps, verifySignature: () => false});
  for (const result of [failed, {duplicate:false, orderId:order.id, captureApplied:false},
    {duplicate:false, reconciliationRequired:true, orderId:order.id},
    {...verified, order:{...order, refund_status:'partial'}},
    {...verified, order:{...order, payment_status:'failed'}}]) {
    await handoffCapturedPayment(result, submit, 'production');
  }
  assert.deepEqual(calls, [order.id]);
});

test('refund webhooks transition full refunds to REFUNDED, retain partial/pending states, and tolerate out-of-order and duplicate deliveries', async () => {
  const createRefundPool = (totalPaise = 1000) => {
    const state = {
      events: new Map(),
      refunds: new Map(),
      order: { id: 'TRV-refund-1', total_paise: totalPaise, currency: 'INR', status: 'paid',
        payment_status: 'captured', lifecycle_state: 'PAYMENT_VERIFIED', refund_status: 'none', refunded_paise: 0 },
    };
    const pool = {
      async connect() {
        let snapshot = null;
        return {
          async query(sql, params = []) {
            const stmt = sql.trim();
            if (stmt === 'BEGIN') {
              snapshot = {
                events: new Map(state.events),
                refunds: new Map([...state.refunds].map(([k, v]) => [k, { ...v }])),
                order: { ...state.order },
              };
              return { rows: [] };
            }
            if (stmt.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };
            if (stmt.startsWith('INSERT INTO webhook_events')) {
              const [id, eventType, payload] = params;
              if (state.events.has(id)) return { rows: [] };
              state.events.set(id, { eventType, payload });
              return { rows: [{ id }] };
            }
            if (stmt.startsWith('SELECT id, total_paise, currency FROM orders')) {
              return { rows: [{ id: state.order.id, total_paise: state.order.total_paise, currency: state.order.currency }] };
            }
            if (stmt.startsWith('SELECT id, order_id, payment_id, amount_paise, status FROM refunds')) {
              const found = state.refunds.get(params[0]);
              return { rows: found ? [{ ...found }] : [] };
            }
            if (stmt.startsWith('UPDATE refunds SET status=')) {
              const existing = [...state.refunds.values()].find((r) => r.id === params[0]);
              if (existing) existing.status = params[1];
              return { rows: [] };
            }
            if (stmt.startsWith('INSERT INTO refunds(')) {
              state.refunds.set(params[3], {
                id: params[0], order_id: params[1], payment_id: params[2],
                provider_refund_id: params[3], amount_paise: params[4], status: params[5],
              });
              return { rows: [] };
            }
            if (stmt.includes('sum(amount_paise)')) {
              const processed = [...state.refunds.values()]
                .filter((r) => r.order_id === params[0] && r.payment_id === params[1] && r.status === 'processed')
                .reduce((sum, r) => sum + Number(r.amount_paise), 0);
              return { rows: [{ processed: String(processed) }] };
            }
            if (stmt.startsWith('UPDATE orders SET status=$2')) {
              state.order = {
                ...state.order,
                status: params[1],
                payment_status: params[1],
                refund_status: params[2],
                refunded_paise: params[3],
                lifecycle_state: params[4],
              };
              return { rows: [] };
            }
            if (stmt === 'COMMIT') { snapshot = null; return { rows: [] }; }
            if (stmt === 'ROLLBACK') {
              if (snapshot) {
                state.events = snapshot.events;
                state.refunds = snapshot.refunds;
                state.order = snapshot.order;
              }
              snapshot = null;
              return { rows: [] };
            }
            throw new Error(`Unexpected SQL in refund lifecycle test: ${stmt}`);
          },
          release() {},
        };
      },
    };
    return { pool, state };
  };

  // Pending -> Partial -> Delayed created/failed out of order -> Remainder processed -> Full REFUNDED -> Duplicate
  const { pool, state } = createRefundPool(1000);

  await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-created-1', eventType: 'refund.created', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_1', refundAmount: 400, refundCurrency: 'INR' },
  });
  assert.equal(state.order.status, 'refund_pending');
  assert.equal(state.order.payment_status, 'refund_pending');
  assert.equal(state.order.refund_status, 'pending');
  assert.equal(state.order.lifecycle_state, 'REFUND_PENDING');
  assert.equal(state.order.refunded_paise, 0);

  await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-proc-1', eventType: 'refund.processed', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_1', refundAmount: 400, refundCurrency: 'INR' },
  });
  assert.equal(state.order.status, 'partially_refunded');
  assert.equal(state.order.payment_status, 'partially_refunded');
  assert.equal(state.order.refund_status, 'partial');
  assert.equal(state.order.lifecycle_state, 'REFUND_PENDING');
  assert.equal(state.order.refunded_paise, 400);

  // Full remainder processed -> REFUNDED
  await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-proc-2', eventType: 'refund.processed', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_2', refundAmount: 600, refundCurrency: 'INR' },
  });
  assert.equal(state.order.status, 'refunded');
  assert.equal(state.order.payment_status, 'refunded');
  assert.equal(state.order.refund_status, 'refunded');
  assert.equal(state.order.lifecycle_state, 'REFUNDED');
  assert.equal(state.order.refunded_paise, 1000);

  // Out-of-order delayed refund.created / refund.failed delivery for rfnd_2 must not downgrade REFUNDED or processed status
  await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-ooo-created-2', eventType: 'refund.created', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_2', refundAmount: 600, refundCurrency: 'INR' },
  });
  await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-ooo-failed-2', eventType: 'refund.failed', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_2', refundAmount: 600, refundCurrency: 'INR' },
  });
  assert.equal(state.refunds.get('rfnd_2').status, 'processed');
  assert.equal(state.order.lifecycle_state, 'REFUNDED');
  assert.equal(state.order.status, 'refunded');
  assert.equal(state.order.refunded_paise, 1000);

  // Repeated duplicate webhook delivery is a no-op
  const dup = await processRazorpayWebhookEvent({
    pool, eventKey: 'evt-proc-2', eventType: 'refund.processed', eventPayload: {},
    payment: { refundPaymentId: 'pay_1', refundId: 'rfnd_2', refundAmount: 600, refundCurrency: 'INR' },
  });
  assert.deepEqual(dup, { duplicate: true, orderId: null });
  assert.equal(state.order.lifecycle_state, 'REFUNDED');
  assert.equal(state.order.refunded_paise, 1000);

  // Single-shot full refund directly transitions to REFUNDED
  const full = createRefundPool(249900);
  await processRazorpayWebhookEvent({
    pool: full.pool, eventKey: 'evt-full-1', eventType: 'refund.processed', eventPayload: {},
    payment: { refundPaymentId: 'pay_full', refundId: 'rfnd_full', refundAmount: 249900, refundCurrency: 'INR' },
  });
  assert.equal(full.state.order.status, 'refunded');
  assert.equal(full.state.order.payment_status, 'refunded');
  assert.equal(full.state.order.refund_status, 'refunded');
  assert.equal(full.state.order.lifecycle_state, 'REFUNDED');
  assert.equal(full.state.order.refunded_paise, 249900);
});
