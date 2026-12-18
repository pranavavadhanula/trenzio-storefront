import test from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pg from 'pg';
import { assertPaymentSchemaReady, PaymentSchemaNotReadyError } from './paymentSchema.mjs';

const url = process.env.FINANCIAL_TEST_DATABASE_URL;
const dir = process.env.FINANCIAL_TEST_DATA_DIRECTORY;
test('payment readiness reads only catalog metadata and fails closed on incompatible schemas', { skip: !url || !dir }, async (t) => {
  assert.ok(!process.env.VERCEL_ENV && !process.env.PREVIEW_DATABASE_URL && !process.env.DATABASE_URL && !process.env.POSTGRES_URL && !process.env.POSTGRES_PRISMA_URL);
  const parsed = new URL(url);
  assert.ok(['postgresql:', 'postgres:'].includes(parsed.protocol) && !parsed.search && !parsed.hash);
  assert.ok(Number(parsed.port) > 1024 && parsed.port !== '5432');
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.equal(parsed.username, 'trevori_test');
  assert.equal(parsed.pathname, '/trevori_financial_test');
  assert.match(dir, /^\/(?:private\/)?tmp\/trevori-pg17-[A-Za-z0-9]+\/data$/);
  assert.equal(realpathSync(dir), dir);
  assert.equal(readFileSync(join(dirname(dir), 'trevori-test-owner'), 'utf8'), 'trevori-financial-disposable');
  const pool = new pg.Pool({ connectionString: url, ssl: false });
  const client = await pool.connect();
  try {
    const { rows: [identity] } = await client.query("SELECT current_database() AS db,current_user AS role,current_setting('data_directory') AS dir,current_setting('listen_addresses') AS listen,current_setting('server_version_num')::int AS version");
    assert.equal(identity.db, 'trevori_financial_test');
    assert.equal(identity.role, 'trevori_test');
    assert.equal(identity.dir, dir);
    assert.equal(identity.listen, '127.0.0.1');
    assert.ok(identity.version >= 170000 && identity.version < 180000);

    assert.equal((await client.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n, 0);
    await t.test('payment HTTP handlers reject missing schema', async () => {
      // Exercise the actual HTTP router against a read-only connection with no
      // payment tables. All three paths must fail closed before any writes.
      const { handleApiRequest } = await import('./apiRouter.mjs');
      const { createHmac } = await import('node:crypto');
      const readonlyUrl = new URL(url);
      readonlyUrl.searchParams.set('options', '-c default_transaction_read_only=on');
      process.env.DATABASE_URL = readonlyUrl.toString();
      process.env.RAZORPAY_WEBHOOK_SECRET = 'synthetic-local-webhook';
      process.env.SHOPIFY_WEBHOOK_SECRET = 'synthetic-local-shopify-webhook';
      process.env.PRINTROVE_WEBHOOK_SECRET = 'synthetic-local-printrove-webhook';
      const raw = JSON.stringify({ event: 'refund.processed', payload: {} });
      const signature = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
      const shopifyRaw = JSON.stringify({ id: 1001, financial_status: 'paid', line_items: [] });
      const shopifyHmac = createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET).update(shopifyRaw).digest('base64');
      const printroveRaw = JSON.stringify({ event_id: 'evt-1', event: 'order.updated', data: {} });
      const printroveSig = createHmac('sha256', process.env.PRINTROVE_WEBHOOK_SECRET).update(printroveRaw).digest('hex');
      try {
        for (const [path, headers, body] of [
          ['/api/razorpay/create-order', {}, { items: [{ productId: 'x', name: 'test', unitPriceINR: 1, quantity: 1 }] }],
          ['/api/razorpay/verify', {}, raw],
          ['/api/webhooks/razorpay', { 'x-razorpay-signature': signature }, raw],
          ['/api/webhooks/shopify/orders', { 'x-shopify-hmac-sha256': shopifyHmac, 'x-shopify-webhook-id': 'wh-1' }, shopifyRaw],
          ['/api/webhooks/printrove', { 'x-printrove-signature': printroveSig }, printroveRaw],
        ]) {
          let response;
          const res = { setHeader() {}, status(n) { this.statusCode=n; return this; }, json(v) { response=v; },
            end(v) { response=JSON.parse(v); } };
          await handleApiRequest({ method:'POST', url:path, body, headers }, res);
          assert.equal(res.statusCode, 503, path);
          assert.match(response.error, /Payment storage is unavailable or incompatible/);
        }
      } finally {
        delete process.env.DATABASE_URL;
        delete process.env.RAZORPAY_WEBHOOK_SECRET;
        delete process.env.SHOPIFY_WEBHOOK_SECRET;
        delete process.env.PRINTROVE_WEBHOOK_SECRET;
      }
    });
    assert.equal((await client.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n, 0);
    // Independent local contract from the base initializer and 002 definitions.
    // This contains no migration, seed data or captured Preview metadata.
    await client.query(readFileSync(new URL('./paymentSchema.fixture.sql', import.meta.url), 'utf8'));
    const statements = [];
    const readPool = { async connect() { return {
      async query(sql, params) {
        statements.push(sql);
        assert.match(sql, /^SELECT /);
        return client.query(sql, params);
      },
      release() {},
    }; } };
    const full = { checkout: true, catalog: true, handoff: true };
    await t.test('readiness uses five SELECTs inside a read-only transaction', async () => {
      await client.query('BEGIN READ ONLY');
      try {
        await assertPaymentSchemaReady(readPool, full);
        assert.equal(statements.length, 5);
        await assertPaymentSchemaReady(readPool);
        assert.equal(statements.length, 10);
      } finally { await client.query('ROLLBACK'); }
    });
    await t.test('PostgreSQL parses actual checkout, capture, refund and handoff SQL without executing it', async () => {
      const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
      const router = read('./apiRouter.mjs');
      const payment = read('./paymentFlow.mjs');
      const supplier = read('./printrove.mjs');
      const shopify = read('./shopify.mjs');
      const queries = [
        [read('./auth.mjs'), 'INSERT INTO sessions ('],
        [read('./auth.mjs'), 'INSERT INTO rate_limits ('],
        [read('./backup.mjs'), 'INSERT INTO backups ('],
        [router, 'INSERT INTO password_reset_otps ('],
        [router, 'SELECT * FROM password_reset_otps'],
        [router, "UPDATE orders SET\n         status = COALESCE"],
        [router, 'INSERT INTO orders ('],
        [router, 'SELECT id, razorpay_order_id, total_inr, total_paise'],
        [router, 'SELECT id, total_inr, total_paise, currency, status'],
        [router, 'UPDATE orders SET razorpay_order_id ='],
        [payment, 'INSERT INTO webhook_events ('],
        [payment, 'INSERT INTO refunds('],
        [payment, 'UPDATE orders SET status=$2'],
        [payment, "UPDATE orders\n         SET status = 'paid'"],
        [payment, "UPDATE orders SET status = 'paid'"],
        [shopify, 'INSERT INTO webhook_events ('],
        [shopify, 'INSERT INTO orders ('],
        [supplier, "UPDATE orders\n     SET printrove_submission_status = 'submitting'"],
        [supplier, 'UPDATE orders\n     SET printrove_order_id = COALESCE'],
        [supplier, 'UPDATE orders\n           SET printrove_status = COALESCE'],
        [supplier, 'INSERT INTO integration_tokens'],
        [supplier, 'INSERT INTO printrove_sync_logs'],
      ];
      await client.query('BEGIN READ ONLY');
      try {
        for (const [source, prefix] of queries) {
          const start = source.indexOf('`' + prefix);
          assert.ok(start >= 0, prefix);
          const sql = source.slice(start + 1, source.indexOf('`', start + 1));
          assert.doesNotMatch(sql, /;|\$\{/);
          await client.query('PREPARE check_shape AS ' + sql);
          await client.query('DEALLOCATE check_shape');
        }
      } finally { await client.query('ROLLBACK'); }
    });
    for (const ddl of [
      'ALTER TABLE refunds RENAME TO refunds_missing',
      'ALTER TABLE orders DROP COLUMN total_paise',
      'ALTER TABLE orders ALTER COLUMN total_paise TYPE bigint',
      'ALTER TABLE orders ALTER COLUMN payment_status DROP NOT NULL',
      'ALTER TABLE orders ALTER COLUMN refunded_paise SET DEFAULT 1',
      'ALTER TABLE refunds DROP CONSTRAINT refunds_amount_paise_check',
      'ALTER TABLE refunds DROP CONSTRAINT refunds_order_id_fkey',
      'ALTER TABLE sessions DROP CONSTRAINT sessions_user_id_fkey',
      'ALTER TABLE orders DROP CONSTRAINT orders_user_id_fkey',
      'DROP INDEX orders_razorpay_payment_idx',
      'CREATE UNIQUE INDEX null_collision ON orders(razorpay_order_id) NULLS NOT DISTINCT',
      'CREATE UNIQUE INDEX second_key ON refunds(provider_refund_id) NULLS NOT DISTINCT',
      'ALTER TABLE orders ALTER COLUMN refunded_paise DROP DEFAULT; ALTER TABLE orders ALTER COLUMN refunded_paise ADD GENERATED ALWAYS AS IDENTITY',
      'ALTER TABLE orders DROP COLUMN total_paise; ALTER TABLE orders ADD COLUMN total_paise integer GENERATED ALWAYS AS (total_inr * 100) STORED NOT NULL',
      "DROP INDEX refunds_provider_id_idx; CREATE UNIQUE INDEX wrong ON refunds(provider_refund_id) WHERE status='processed'",
      'ALTER TABLE webhook_events ALTER COLUMN processed_at SET DEFAULT now()',
      'ALTER TABLE webhook_events ADD COLUMN missing_input text NOT NULL',
      'ALTER TABLE webhook_events DROP CONSTRAINT webhook_events_pkey',
      'ALTER TABLE printrove_products DROP COLUMN in_stock',
      'ALTER TABLE integration_tokens DROP COLUMN provider',
      'ALTER TABLE orders DROP COLUMN printrove_reference_number',
      'CREATE TEMP TABLE orders (LIKE public.orders)',
    ]) {
      await t.test('rejects ' + ddl.split(';')[0], async () => {
        await client.query('BEGIN');
        try {
          await client.query(ddl);
          await assert.rejects(() => assertPaymentSchemaReady(readPool, full), PaymentSchemaNotReadyError);
        } finally { await client.query('ROLLBACK'); }
      });
    }
    await t.test('capture and refund readiness do not depend on unrelated catalog or auth tables', async () => {
      await client.query('BEGIN');
      try {
        await client.query('ALTER TABLE printrove_products RENAME TO hidden; ALTER TABLE sessions RENAME TO hidden_sessions');
        await assertPaymentSchemaReady(readPool);
        await assert.rejects(() => assertPaymentSchemaReady(readPool, { checkout: true }), PaymentSchemaNotReadyError);
        await assert.rejects(() => assertPaymentSchemaReady(readPool, { handoff: true }), PaymentSchemaNotReadyError);
      } finally { await client.query('ROLLBACK'); }
    });
    await t.test('checkout retry and callback SQL isolate two accounts and a guest', async () => {
      const source = readFileSync(new URL('./apiRouter.mjs', import.meta.url), 'utf8');
      const reads = ['SELECT id, razorpay_order_id, total_inr, total_paise', 'SELECT id, total_inr, total_paise, currency, status'];
      await client.query('BEGIN');
      try {
        for (const id of ['a','b','guest']) {
          const owner = id === 'guest' ? null : id;
          if (owner) await client.query("INSERT INTO users(id,name,email) VALUES ($1,'synthetic',$2)",[owner, id+'@example.invalid']);
          await client.query('INSERT INTO orders(id,user_id,idempotency_key,razorpay_order_id) VALUES ($1,$2,$3,$4)',
            [id, owner, 'retry_'+id, 'order_'+id]);
        }
        for (const [i,prefix] of reads.entries()) {
          const start = source.indexOf('`' + prefix);
          assert.ok(start >= 0);
          const sql = source.slice(start + 1, source.indexOf('`',start + 1));
          assert.match(sql, /^SELECT [^;]+$/);
          for (const target of ['a','b','guest']) {
            for (const caller of ['a','b',null]) {
              const {rows} = await client.query(sql, [(i ? 'order_' : 'retry_') + target, caller]);
              assert.deepEqual(rows.map(row => row.id), (caller ?? 'guest') === target ? [target] : []);
            }
          }
        }
      } finally { await client.query('ROLLBACK'); }
    });
    await t.test('signed callback replay exposes no account order to guests or another customer', async () => {
      const { handleApiRequest } = await import('./apiRouter.mjs');
      const { createHash, createHmac, randomBytes } = await import('node:crypto');
      const originalFetch = globalThis.fetch;
      const local = new URL(url);
      local.searchParams.set('options', '-c default_transaction_read_only=on');
      const settings = {
        DATABASE_URL: local.toString(), RAZORPAY_KEY_ID: 'rzp_test_placeholder',
        RAZORPAY_KEY_SECRET: randomBytes(32).toString('hex'),
      };
      const previous = new Map(Object.keys(settings).map(k => [k,process.env[k]]));
      const payment = { id:'pay_synthetic', order_id:'order_synthetic', amount:94900, currency:'INR', status:'captured' };
      const signature = createHmac('sha256',settings.RAZORPAY_KEY_SECRET)
        .update(payment.order_id+'|'+payment.id).digest('hex');
      let lookups = 0;
      try {
        Object.assign(process.env,settings);
        globalThis.fetch = async (target, options) => {
          lookups++;
          assert.equal(options.method ?? 'GET','GET');
          assert.ok(String(target).endsWith('/payments/'+payment.id));
          return Response.json(payment);
        };
        for (const id of ['owner','other']) {
          await client.query("INSERT INTO users(id,name,email) VALUES ($1,'synthetic',$2)",[id,id+'@example.invalid']);
          await client.query("INSERT INTO sessions(id,user_id,expires_at) VALUES ($1,$2,now()+interval '5 minutes')",
            [createHash('sha256').update(id).digest('hex'),id]);
        }
        await client.query(`INSERT INTO orders(id,user_id,razorpay_order_id,razorpay_payment_id,total_inr,total_paise,
            status,payment_status,lifecycle_state,paid_at) VALUES
            ('private-order','owner',$1,$2,949,94900,'paid','captured','PAYMENT_VERIFIED',now())`,[payment.order_id,payment.id]);
        for (const caller of ['', 'other', 'owner']) {
          const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
          await handleApiRequest({ method:'POST',url:'/api/razorpay/verify',
            headers:{cookie:caller ? 'trevori_session='+caller : ''},
            body:{razorpay_order_id:payment.order_id,razorpay_payment_id:payment.id,razorpay_signature:signature},
          },res);
          if (caller === 'owner') {
            assert.equal(res.statusCode,200);
            assert.equal(res.body.duplicate,true);
            assert.equal(res.body.publicOrderId,'private-order');
            assert.equal(res.body.printrove,null);
          } else {
            assert.equal(res.statusCode,409);
            assert.deepEqual(Object.keys(res.body),['error']);
            assert.equal(lookups,0);
          }
        }
        assert.equal(lookups,1);
      } finally {
        globalThis.fetch = originalFetch;
        for (const [k,v] of previous) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await client.query("DELETE FROM orders WHERE id='private-order'");
        await client.query("DELETE FROM users WHERE id IN ('owner','other')");
      }
    });
    await t.test('customer and admin reads use provisioned tables and report missing schema without bootstrap', async () => {
      const { handleApiRequest } = await import('./apiRouter.mjs');
      const { getPool } = await import('./db.mjs');
      const local = new URL(url);
      local.searchParams.set('options', '-c default_transaction_read_only=on');
      process.env.DATABASE_URL = local.toString();
      try {
        async function read(path, expected) {
          const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
          await handleApiRequest({ method:'GET', url:path, headers:{cookie:'trevori_session=synthetic'} }, res);
          assert.equal(res.statusCode, expected, path);
          if (expected === 503) assert.deepEqual(res.body, { error: 'Required application storage is not initialized. Contact support.' });
        }
        await read('/api/auth/me', 200);
        await read('/api/admin/me', 200);
        await read('/api/orders', 401);
        await read('/api/admin/orders', 403);
        await client.query('ALTER TABLE sessions RENAME TO unavailable_sessions');
        try { await read('/api/auth/me', 503); }
        finally { await client.query('ALTER TABLE unavailable_sessions RENAME TO sessions'); }
        await read('/api/auth/me', 200);
        const { createHash } = await import('node:crypto');
        await client.query("INSERT INTO sessions(id,user_id,role,expires_at) VALUES ($1,NULL,'admin',now()+interval '5 minutes')",
          [createHash('sha256').update('synthetic-admin').digest('hex')]);
        await client.query('ALTER TABLE refunds RENAME TO unavailable_refunds');
        try {
          for (const postPath of [
            '/api/admin/orders/ord-1/printrove-submit',
            '/api/admin/orders/ord-1/printrove-sync',
            '/api/admin/orders/ord-1/printrove-cancel',
            '/api/admin/printrove/sync-orders',
          ]) {
            const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
            await handleApiRequest({ method: 'POST', url: postPath, body: {}, headers: { cookie: 'trevori_session=synthetic-admin' } }, res);
            assert.equal(res.statusCode, 503, postPath);
            assert.match(res.body.error, /Payment storage is unavailable or incompatible/);
          }
        } finally {
          await client.query('ALTER TABLE unavailable_refunds RENAME TO refunds');
          await client.query("DELETE FROM sessions WHERE id = $1", [createHash('sha256').update('synthetic-admin').digest('hex')]);
        }
      } finally {
        await getPool().end();
        delete process.env.DATABASE_URL;
      }
    });
    await assertPaymentSchemaReady(readPool, full);
    const { rows } = await client.query('SELECT (SELECT count(*) FROM orders) + (SELECT count(*) FROM refunds) + (SELECT count(*) FROM webhook_events) AS total');
    assert.equal(Number(rows[0].total), 0);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
});
