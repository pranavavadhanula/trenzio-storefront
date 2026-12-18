import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { realpathSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pg from 'pg';
import { markCapturedPaymentOnce, processRazorpayWebhookEvent } from './paymentFlow.mjs';
import { hasAuthoritativeCapturedPayment } from './printrove.mjs';

test('disposable local payment persistence', async () => {
  const url = new URL(process.env.FINANCIAL_TEST_DATABASE_URL);
  const dir = process.env.FINANCIAL_TEST_DATA_DIRECTORY;
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username, 'trevori_test');
  assert.equal(url.pathname, '/trevori_financial_test');
  assert.match(dir, /^\/(?:private\/)?tmp\/trevori-pg17-[A-Za-z0-9]+\/data$/);
  assert.equal(realpathSync(dir), dir);
  assert.equal(readFileSync(join(dirname(dir), 'trevori-test-owner'), 'utf8'), 'trevori-financial-disposable');

  // Isolate tables in a per-test schema so concurrent integration runs cannot race on public.
  const isolatedSchema = `payment_only_${randomBytes(6).toString('hex')}`;
  const bootstrapPool = new pg.Pool({ connectionString: url.toString(), ssl: false });
  await bootstrapPool.query(`CREATE SCHEMA ${isolatedSchema}`);
  const isolatedUrl = new URL(url.toString());
  isolatedUrl.searchParams.set('options', `-c search_path=${isolatedSchema}`);
  const pool = new pg.Pool({ connectionString: isolatedUrl.toString(), ssl: false });
  try {
    const {rows:[identity]} = await pool.query("SELECT current_database() AS db, current_user AS role, current_schema() AS schema_name, current_setting('data_directory') AS dir, current_setting('listen_addresses') AS listen, current_setting('server_version_num')::int AS version");
    assert.equal(identity.db, 'trevori_financial_test');
    assert.equal(identity.role, 'trevori_test');
    assert.equal(identity.schema_name, isolatedSchema);
    assert.equal(identity.dir, dir);
    assert.equal(identity.listen, '127.0.0.1');
    assert.ok(identity.version >= 170000 && identity.version < 180000);
    await pool.query(`CREATE TABLE orders (
      id text PRIMARY KEY, user_id text, razorpay_order_id text UNIQUE, razorpay_payment_id text UNIQUE,
      total_inr integer NOT NULL, total_paise integer NOT NULL DEFAULT 0,
      currency text NOT NULL DEFAULT 'INR', status text NOT NULL DEFAULT 'pending',
      payment_status text NOT NULL DEFAULT 'pending', refund_status text NOT NULL DEFAULT 'none',
      refunded_paise integer NOT NULL DEFAULT 0, lifecycle_state text NOT NULL DEFAULT 'CREATED',
      paid_at timestamptz, updated_at timestamptz DEFAULT now());
      CREATE TABLE webhook_events (id text PRIMARY KEY, provider text NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL);
      CREATE TABLE refunds (id text PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id),
        payment_id text NOT NULL, provider_refund_id text UNIQUE, amount_paise integer NOT NULL CHECK(amount_paise > 0),
        status text NOT NULL, idempotency_key text UNIQUE, provider_payload jsonb NOT NULL DEFAULT '{}',
        updated_at timestamptz DEFAULT now());`);
    await pool.query("INSERT INTO orders(id,razorpay_order_id,total_inr,total_paise,lifecycle_state) VALUES ('a','order_a',949,94900,'PAYMENT_PENDING'),('b','order_b',949,94900,'PAYMENT_PENDING')");
    await pool.query("UPDATE orders SET user_id='owner-a' WHERE id='a'");
    for (const caller of [null, 'owner-b']) {
      assert.equal(await markCapturedPaymentOnce(pool,'order_a','pay_a',94900,'INR',caller), null);
    }
    assert.equal((await pool.query("SELECT status FROM orders WHERE id='a'")).rows[0].status, 'pending');
    const callbacks = await Promise.all([1,2].map(() => markCapturedPaymentOnce(pool,'order_a','pay_a',94900,'INR','owner-a')));
    assert.equal(callbacks.filter(Boolean).length, 1);
    const event = {pool,eventKey:'capture_b',eventType:'payment.captured',eventPayload:{},
      payment:{orderId:'order_b',paymentId:'pay_b',amount:94900,currency:'INR',status:'captured'}};
    await pool.query("CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$; CREATE TRIGGER fail_write BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION fail_write()");
    await assert.rejects(() => processRazorpayWebhookEvent(event), /synthetic failure/);
    assert.equal(Number((await pool.query("SELECT count(*) FROM webhook_events")).rows[0].count),0);
    await pool.query('DROP TRIGGER fail_write ON orders');
    const events = await Promise.all([1,2].map(() => processRazorpayWebhookEvent(event)));
    assert.equal(events.filter(x => x.duplicate).length,1);
    const {rows:[paid]} = await pool.query("SELECT * FROM orders WHERE id='b'");
    assert.equal(paid.status,'paid'); assert.equal(paid.payment_status,'captured');
    assert.equal(paid.total_paise,94900); assert.equal(paid.currency,'INR');
    assert.ok(paid.paid_at); assert.equal(hasAuthoritativeCapturedPayment(paid),true);
    const refund = {pool,eventKey:'refund_b',eventType:'refund.processed',eventPayload:{},
      payment:{refundPaymentId:'pay_b',refundId:'rf_b',refundAmount:94900,refundCurrency:'INR'}};
    await Promise.all([1,2].map(() => processRazorpayWebhookEvent(refund)));
    const {rows:[refunded]} = await pool.query("SELECT * FROM orders WHERE id='b'");
    assert.equal(refunded.status,'refunded');
    assert.equal(refunded.payment_status,'refunded');
    assert.equal(refunded.refund_status,'refunded');
    assert.equal(refunded.lifecycle_state,'REFUNDED');
    assert.equal(refunded.refunded_paise,94900); assert.equal(hasAuthoritativeCapturedPayment(refunded),false);
    assert.equal(Number((await pool.query('SELECT count(*) FROM refunds')).rows[0].count),1);
    await assert.rejects(() => processRazorpayWebhookEvent({...event,eventKey:'late_capture'}), error => error.code === 'RAZORPAY_WEBHOOK_RETRYABLE');

    // Full pending -> partial -> out-of-order delayed -> full REFUNDED lifecycle verification on real PG17.
    await pool.query("INSERT INTO orders(id,razorpay_order_id,razorpay_payment_id,total_inr,total_paise,status,payment_status,lifecycle_state,paid_at) VALUES ('g','order_g','pay_g',1000,100000,'paid','captured','PAYMENT_VERIFIED',now())");
    await processRazorpayWebhookEvent({pool,eventKey:'refund_g_created',eventType:'refund.created',eventPayload:{},
      payment:{refundPaymentId:'pay_g',refundId:'rf_g1',refundAmount:40000,refundCurrency:'INR'}});
    const {rows:[gPending]} = await pool.query("SELECT status,payment_status,refund_status,lifecycle_state,refunded_paise FROM orders WHERE id='g'");
    assert.deepEqual(gPending, {status:'refund_pending',payment_status:'refund_pending',refund_status:'pending',lifecycle_state:'REFUND_PENDING',refunded_paise:0});
    await processRazorpayWebhookEvent({pool,eventKey:'refund_g_partial',eventType:'refund.processed',eventPayload:{},
      payment:{refundPaymentId:'pay_g',refundId:'rf_g1',refundAmount:40000,refundCurrency:'INR'}});
    const {rows:[gPartial]} = await pool.query("SELECT status,payment_status,refund_status,lifecycle_state,refunded_paise FROM orders WHERE id='g'");
    assert.deepEqual(gPartial, {status:'partially_refunded',payment_status:'partially_refunded',refund_status:'partial',lifecycle_state:'REFUND_PENDING',refunded_paise:40000});
    await processRazorpayWebhookEvent({pool,eventKey:'refund_g_full',eventType:'refund.processed',eventPayload:{},
      payment:{refundPaymentId:'pay_g',refundId:'rf_g2',refundAmount:60000,refundCurrency:'INR'}});
    await processRazorpayWebhookEvent({pool,eventKey:'refund_g_late_failed',eventType:'refund.failed',eventPayload:{},
      payment:{refundPaymentId:'pay_g',refundId:'rf_g2',refundAmount:60000,refundCurrency:'INR'}});
    const dupFull = await processRazorpayWebhookEvent({pool,eventKey:'refund_g_full',eventType:'refund.processed',eventPayload:{},
      payment:{refundPaymentId:'pay_g',refundId:'rf_g2',refundAmount:60000,refundCurrency:'INR'}});
    assert.equal(dupFull.duplicate,true);
    const {rows:[gFull]} = await pool.query("SELECT status,payment_status,refund_status,lifecycle_state,refunded_paise FROM orders WHERE id='g'");
    assert.deepEqual(gFull, {status:'refunded',payment_status:'refunded',refund_status:'refunded',lifecycle_state:'REFUNDED',refunded_paise:100000});

    // Unmatched authenticated refunds remain durable and block both capture paths.
    await pool.query("INSERT INTO orders(id,razorpay_order_id,total_inr,total_paise,lifecycle_state) VALUES ('c','order_c',949,94900,'PAYMENT_PENDING'),('d','order_d',949,94900,'PAYMENT_PENDING')");
    const unmatched = {pool,eventKey:'refund_c',eventType:'refund.processed',eventPayload:{},
      payment:{refundPaymentId:'pay_c',refundId:'rf_c',refundAmount:94900,refundCurrency:'INR'}};
    const held = await processRazorpayWebhookEvent(unmatched);
    assert.equal(held.reconciliationRequired,true);
    assert.equal((await processRazorpayWebhookEvent(unmatched)).duplicate,true);
    const {rows:[hold]} = await pool.query("SELECT payload #>> '{payload,refund,entity,payment_id}' AS payment_id FROM webhook_events WHERE id='refund_c'");
    assert.equal(hold.payment_id,'pay_c');
    assert.equal(await markCapturedPaymentOnce(pool,'order_c','pay_c',94900,'INR'),null);
    const captureC = {pool,eventKey:'capture_c',eventType:'payment.captured',eventPayload:{},
      payment:{orderId:'order_c',paymentId:'pay_c',amount:94900,currency:'INR',status:'captured'}};
    await assert.rejects(() => processRazorpayWebhookEvent(captureC), error => error.code === 'RAZORPAY_WEBHOOK_RETRYABLE');
    const {rows:[c]} = await pool.query("SELECT * FROM orders WHERE id='c'");
    assert.equal(c.status,'pending'); assert.equal(hasAuthoritativeCapturedPayment(c),false);
    assert.equal(Number((await pool.query("SELECT count(*) FROM webhook_events WHERE id='capture_c'")).rows[0].count),0);

    // Force refund to own the advisory lock first; capture must wait for its commit.
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query("SELECT pg_advisory_xact_lock(hashtextextended('razorpay:pay_d',0))");
      const concurrentRefund = {...unmatched,eventKey:'refund_d',payment:{...unmatched.payment,refundPaymentId:'pay_d',refundId:'rf_d'}};
      const pendingRefund = processRazorpayWebhookEvent(concurrentRefund);
      // Wait until the refund connection is blocked on the advisory lock.
      let waiting = false;
      for (let n=0;n<100;n++) {
        const {rows:[r]}=await locker.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted");
        if (r.n>0) { waiting=true; break; }
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(waiting,true);
      await locker.query('COMMIT');
      // A second capture can race the queued refund; lock ordering is FIFO.
      const pendingCapture = markCapturedPaymentOnce(pool,'order_d','pay_d',94900,'INR');
      assert.equal((await pendingRefund).reconciliationRequired,true);
      assert.equal(await pendingCapture,null);
      const {rows:[d]}=await pool.query("SELECT * FROM orders WHERE id='d'");
      assert.equal(d.status,'pending'); assert.equal(hasAuthoritativeCapturedPayment(d),false);
    } finally { await locker.query('ROLLBACK').catch(()=>{}); locker.release(); }

    // A failed hold insert must roll back and permit a provider retry.
    await pool.query("CREATE FUNCTION fail_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hold write failed'; END $$; CREATE TRIGGER fail_hold BEFORE INSERT ON webhook_events FOR EACH ROW EXECUTE FUNCTION fail_hold()");
    const retryHold = {...unmatched,eventKey:'refund_retry'};
    await assert.rejects(() => processRazorpayWebhookEvent(retryHold), /hold write failed/);
    assert.equal(Number((await pool.query("SELECT count(*) FROM webhook_events WHERE id='refund_retry'")).rows[0].count),0);
    await pool.query('DROP TRIGGER fail_hold ON webhook_events');
    assert.equal((await processRazorpayWebhookEvent(retryHold)).reconciliationRequired,true);

    // An incomplete refund with a known payment ID still holds late capture.
    await pool.query("INSERT INTO orders(id,razorpay_order_id,total_inr,total_paise,lifecycle_state) VALUES ('f','order_f',949,94900,'PAYMENT_PENDING')");
    const incomplete = {...unmatched,eventKey:'refund_incomplete',payment:{refundPaymentId:'pay_f'}};
    assert.equal((await processRazorpayWebhookEvent(incomplete)).reconciliationRequired,true);
    assert.equal(await markCapturedPaymentOnce(pool,'order_f','pay_f',94900,'INR'),null);
    const {rows:[f]} = await pool.query("SELECT * FROM orders WHERE id='f'");
    assert.equal(hasAuthoritativeCapturedPayment(f),false);

    // Capture-first ordering: the refund serializes behind capture and must
    // transition the persisted order out of eligibility.
    await pool.query("INSERT INTO orders(id,razorpay_order_id,total_inr,total_paise,lifecycle_state) VALUES ('e','order_e',949,94900,'PAYMENT_PENDING')");
    const captureE = {pool,eventKey:'capture_e',eventType:'payment.captured',eventPayload:{},
      payment:{orderId:'order_e',paymentId:'pay_e',amount:94900,currency:'INR',status:'captured'}};
    const refundE = {...unmatched,eventKey:'refund_e',payment:{...unmatched.payment,refundPaymentId:'pay_e',refundId:'rf_e'}};
    const lockE = await pool.connect();
    try {
      await lockE.query('BEGIN');
      await lockE.query("SELECT pg_advisory_xact_lock(hashtextextended('razorpay:pay_e',0))");
      const capturePromise = processRazorpayWebhookEvent(captureE);
      let queued = false;
      for (let n=0;n<100;n++) {
        const {rows:[r]} = await lockE.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted");
        if (r.n>0) { queued=true; break; }
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(queued,true);
      const refundPromise = processRazorpayWebhookEvent(refundE);
      await lockE.query('COMMIT');
      await Promise.all([capturePromise,refundPromise]);
      const {rows:[e]} = await pool.query("SELECT * FROM orders WHERE id='e'");
      assert.equal(e.status,'refunded'); assert.equal(e.lifecycle_state,'REFUNDED'); assert.equal(e.refunded_paise,94900);
      assert.equal(hasAuthoritativeCapturedPayment(e),false);
      assert.equal(await markCapturedPaymentOnce(pool,'order_e','pay_e',94900,'INR'),null);
    } finally { await lockE.query('ROLLBACK').catch(()=>{}); lockE.release(); }
  } finally {
    await pool.end();
    await bootstrapPool.query(`DROP SCHEMA IF EXISTS ${isolatedSchema} CASCADE`).catch(() => {});
    await bootstrapPool.end();
  }
});
