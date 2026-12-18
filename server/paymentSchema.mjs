// Payment readiness is deliberately uncached. Catalog reads only.
export const paymentSchemaRequirements = {
  orders: {
    id: 'text', user_id: 'text?', customer_name: 'text?', customer_email: 'text?', customer_phone: 'text?',
    items: 'jsonb', coupon_code: 'text?', subtotal_inr: 'integer', discount_inr: 'integer',
    shipping_inr: 'integer', total_inr: 'integer', total_paise: 'integer', currency: 'text',
    status: 'text', payment_status: 'text', refund_status: 'text', refunded_paise: 'integer',
    lifecycle_state: 'text', paid_at: 'timestamp with time zone?', created_at: 'timestamp with time zone', updated_at: 'timestamp with time zone',
    razorpay_order_id: 'text?', razorpay_payment_id: 'text?', shipping_address: 'text?',
    shipping_details: 'jsonb', idempotency_key: 'text?', printrove_submission_status: 'text',
  },
  refunds: {
    id: 'text', order_id: 'text', payment_id: 'text', provider_refund_id: 'text?',
    amount_paise: 'integer', status: 'text', provider_payload: 'jsonb', speed: 'text',
    created_at: 'timestamp with time zone', updated_at: 'timestamp with time zone', idempotency_key: 'text?',
  },
  webhook_events: { id: 'text', provider: 'text', event_type: 'text', payload: 'jsonb',
    processed_at: 'timestamp with time zone?', status: 'text', attempts: 'integer', updated_at: 'timestamp with time zone' },
  integration_tokens: { provider: 'text', access_token: 'text?', refresh_token: 'text?',
    expires_at: 'timestamp with time zone?', refresh_expires_at: 'timestamp with time zone?',
    merchant_id: 'text?', updated_at: 'timestamp with time zone' },
  printrove_sync_logs: { id: 'text', sync_type: 'text', status: 'text', summary: 'jsonb',
    error_message: 'text?', created_at: 'timestamp with time zone' },
  printrove_products: { id: 'text', printrove_product_id: 'bigint', product_payload: 'jsonb',
    is_active: 'boolean', publication_status: 'text', is_complete: 'boolean', sort_order: 'integer',
    synced_at: 'timestamp with time zone', custom_price_inr: 'integer?', total_price: 'numeric(10,2)?',
    in_stock: 'boolean', shopify_variant_map: 'jsonb' },
  sessions: { id: 'text', user_id: 'text?', role: 'text', email: 'text?', expires_at: 'timestamp with time zone' },
  users: { id: 'text', name: 'text', email: 'text', phone: 'text?', tier: 'text', credits_inr: 'integer',
    points: 'integer', picture: 'text?', auth_provider: 'text', joined_label: 'text?', created_at: 'timestamp with time zone', password_hash: 'text?' },
};
const handoffOrderColumns = {
  printrove_order_id: 'bigint?', printrove_order_number: 'text?', printrove_reference_number: 'text?',
  printrove_status: 'text?', printrove_idempotency_key: 'text?', tracking_number: 'text?',
  printrove_tracking_url: 'text?', printrove_courier: 'text?', printrove_tracking_events: 'jsonb',
  printrove_timeline: 'jsonb', printrove_error_code: 'text?', printrove_last_error: 'text?',
  printrove_retry_count: 'integer', printrove_next_retry_at: 'timestamp with time zone?',
  printrove_submitted_at: 'timestamp with time zone?', printrove_synced_at: 'timestamp with time zone?',
  shopify_order_id: 'text?', shopify_order_name: 'text?', shopify_sync_status: 'text?', shopify_last_error: 'text?',
};
const catalogSql = `SELECT c.relname AS table_name, a.attname AS column_name,
  pg_catalog.format_type(a.atttypid,a.atttypmod) AS type_name, a.attnotnull AS not_null,
  pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default_expr, a.attidentity AS identity_kind, a.attgenerated AS generated_kind
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY($1::text[])`;
const indexSql = `SELECT t.relname AS table_name, i.indisunique AS is_unique,
  i.indisvalid AND i.indisready AND i.indimmediate AND i.indislive AS valid,
  i.indnullsnotdistinct AS nulls_not_distinct, i.indnkeyatts AS key_count,
  pg_catalog.pg_get_indexdef(i.indexrelid,1,true) AS first_key,
  pg_catalog.pg_get_expr(i.indpred,i.indrelid) AS predicate
  FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
  WHERE n.nspname='public' AND t.relname=ANY($1::text[])`;
const constraintSql = `SELECT t.relname AS table_name, c.contype AS type, c.convalidated AS valid,
  pg_catalog.pg_get_constraintdef(c.oid,true) AS definition
  FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid=c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
  WHERE n.nspname='public' AND t.relname=ANY($1::text[])`;
export class PaymentSchemaNotReadyError extends Error {
  constructor() {
    super('Payment storage is unavailable or incompatible. Contact support.');
    this.name = 'PaymentSchemaNotReadyError';
    this.status = 503;
  }
}
export async function assertPaymentSchemaReady(pool, { checkout = false, catalog = false, handoff = false } = {}) {
  let client;
  try {
    client = await pool.connect();
    // Refunds and captures must not depend on the storefront catalog or session store.
    const tables = ['orders', 'refunds', 'webhook_events'];
    if (checkout) tables.push('users', 'sessions');
    if (catalog || handoff) tables.push('printrove_products');
    if (handoff) tables.push('integration_tokens', 'printrove_sync_logs');
    // Check the unqualified application search path resolves to the inspected schema.
    const { rows: [schema] } = await client.query('SELECT current_schema() AS schema_name');
    if (schema?.schema_name !== 'public') throw new Error();
    // PostgreSQL can implicitly search pg_temp before public. Verify that the
    // unqualified names used by payment SQL resolve to the inspected tables.
    const { rows: resolved } = await client.query(`SELECT name,
      pg_catalog.to_regclass(pg_catalog.quote_ident(name)) =
      pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(name)) AS matches
      FROM pg_catalog.unnest($1::text[]) AS name`, [tables]);
    if (resolved.length !== tables.length || resolved.some(row => row.matches !== true)) throw new Error();
    const { rows: columns } = await client.query(catalogSql, [tables]);
    const { rows: indexes } = await client.query(indexSql, [tables]);
    const { rows: constraints } = await client.query(constraintSql, [tables]);
    for (const table of tables) {
      const fields = table === 'orders' && handoff
        ? { ...paymentSchemaRequirements.orders, ...handoffOrderColumns }
        : paymentSchemaRequirements[table];
      for (const [column, spec] of Object.entries(fields)) {
        const row = columns.find(c => c.table_name === table && c.column_name === column);
        if (!row || row.type_name !== spec.replace('?', '') || (!spec.endsWith('?') && !row.not_null)) throw new Error();
        if (row.generated_kind || row.identity_kind) throw new Error();
        // Nullable fields are explicitly omitted or supplied as NULL by checkout.
        if (spec.endsWith('?') && row.not_null) throw new Error();
      }
    }
    // Reject new mandatory columns that these INSERTs do not populate.
    const inserted = {
      orders: new Set(['id','user_id','customer_name','customer_email','customer_phone','items','coupon_code',
        'subtotal_inr','discount_inr','shipping_inr','total_inr','total_paise','currency','status','payment_status',
        'lifecycle_state','shipping_address','shipping_details','idempotency_key','printrove_submission_status']),
      refunds: new Set(['id','order_id','payment_id','provider_refund_id','amount_paise','status','provider_payload']),
      integration_tokens: new Set(['provider','access_token','refresh_token','expires_at','refresh_expires_at','merchant_id','updated_at']),
      printrove_sync_logs: new Set(['id','sync_type','status','summary','error_message']),
      webhook_events: new Set(['id','provider','event_type','payload']),
    };
    for (const column of columns) {
      const provided = inserted[column.table_name];
      if (provided && !provided.has(column.column_name) && column.not_null &&
          !column.default_expr && !column.identity_kind && !column.generated_kind) throw new Error();
    }
    const unique = (table, column, predicate = null) => {
      const candidates = indexes.filter(i => i.table_name === table && i.is_unique &&
        Number(i.key_count) === 1 && i.first_key === column);
      // Pending orders and refunds can share NULL identifiers. A second, stricter
      // full unique index can break inserts even when a valid partial index exists.
      if (columns.some(c => c.table_name === table && c.column_name === column && !c.not_null) &&
          candidates.some(i => i.predicate === null && i.nulls_not_distinct)) return false;
      return candidates.some(i => i.valid && (i.predicate === null || i.predicate === predicate));
    };
    for (const [table, column, predicate] of [
      ['orders','id',null], ['orders','razorpay_order_id',null],
      ['orders','razorpay_payment_id','(razorpay_payment_id IS NOT NULL)'],
      ['orders','idempotency_key','(idempotency_key IS NOT NULL)'],
      ['refunds','id',null], ['refunds','provider_refund_id','(provider_refund_id IS NOT NULL)'],
      ['refunds','idempotency_key','(idempotency_key IS NOT NULL)'], ['webhook_events','id',null],
      ['sessions','id',null], ['users','id',null], ['integration_tokens','provider',null],
      ['printrove_products','id',null], ['printrove_products','printrove_product_id',null],
      ['printrove_sync_logs','id',null],
      ...(handoff ? [['orders','printrove_order_id','(printrove_order_id IS NOT NULL)']] : []),
    ]) if (tables.includes(table) && !unique(table,column,predicate)) throw new Error();
    for (const table of tables) {
      const key = table === 'integration_tokens' ? 'provider' : 'id';
      if (!constraints.some(c => c.table_name === table && c.type === 'p' && c.valid &&
        c.definition === 'PRIMARY KEY (' + key + ')')) throw new Error();
    }
    if (checkout) {
      for (const [table, action] of [['orders','SET NULL'], ['sessions','CASCADE']]) {
        if (!constraints.some(c => c.table_name === table && c.type === 'f' && c.valid &&
          c.definition.replace('REFERENCES public.', 'REFERENCES ') ===
          'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE ' + action)) throw new Error();
      }
    }
    if (!constraints.some(c => c.table_name === 'refunds' && c.type === 'f' && c.valid &&
      /^FOREIGN KEY \(order_id\) REFERENCES (?:public\.)?orders\(id\) ON DELETE CASCADE$/.test(c.definition))) throw new Error();
    if (!constraints.some(c => c.table_name === 'refunds' && c.type === 'c' && c.valid &&
      /^CHECK \(\(?amount_paise > 0\)?\)$/.test(c.definition))) throw new Error();
    // Values omitted by INSERT must have compatible defaults.
    for (const [table,column,expr] of [
      ['orders','refund_status',"'none'::text"], ['orders','refunded_paise','0'],
      ['refunds','speed',"'normal'::text"], ['refunds','created_at','now()'],
      ['refunds','updated_at','now()'], ['webhook_events','processed_at',null],
      ['webhook_events','status',"'received'::text"], ['webhook_events','attempts','0'],
      ['webhook_events','updated_at','now()'], ['orders','created_at','now()'], ['orders','updated_at','now()'],
      ['orders','razorpay_payment_id',null], ['orders','razorpay_order_id',null], ['orders','paid_at',null],
    ]) {
      const row = columns.find(c => c.table_name === table && c.column_name === column);
      if (!row || row.default_expr !== expr) throw new Error();
    }
  } catch {
    throw new PaymentSchemaNotReadyError();
  } finally {
    client?.release();
  }
}
