/**
 * PostgreSQL access for TREVORI.
 *
 * Works with Neon, Supabase, or any hosted Postgres through a server-only URL.
 * The schema is created lazily on first use, so no manual migration is needed.
 */
import pg from 'pg';

const { Pool } = pg;

let pool = null;
let schemaPromise = null;
const databaseIdentities = new WeakMap();

const DATABASE_URL_KEYS = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL'];

function configuredValue(env, key) {
  const value = env?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function configError(message) {
  return new DatabaseNotConfiguredError(message);
}

export class DatabaseNotConfiguredError extends Error {
  constructor(message = 'Database is not configured for this environment.') {
    super(message);
    this.name = 'DatabaseNotConfiguredError';
    this.status = 503;
  }
}

export function getDatabaseUrl(env = process.env) {
  const previewUrl = configuredValue(env, 'PREVIEW_DATABASE_URL');
  const productionUrl = configuredValue(env, 'DATABASE_URL');
  const aliases = DATABASE_URL_KEYS.slice(1)
    .map((key) => [key, configuredValue(env, key)])
    .filter(([, value]) => value);

  if (env?.VERCEL_ENV === 'preview') {
    if (!previewUrl) {
      throw configError('Preview database is not configured. Set PREVIEW_DATABASE_URL in the Vercel Preview environment.');
    }
    if (DATABASE_URL_KEYS.some((key) => configuredValue(env, key))) {
      throw configError('Conflicting database configuration in Preview. Remove DATABASE_URL, POSTGRES_URL, and POSTGRES_PRISMA_URL; Preview accepts PREVIEW_DATABASE_URL only.');
    }
    return previewUrl;
  }

  if (env?.VERCEL_ENV === 'production') {
    if (previewUrl) {
      throw configError('Conflicting database configuration in Production. Remove PREVIEW_DATABASE_URL.');
    }
    if (!productionUrl) {
      throw configError('Production database is not configured. Set DATABASE_URL in the Vercel Production environment.');
    }
    if (aliases.some(([, value]) => value !== productionUrl)) {
      throw configError('Conflicting database URLs in Production. Configure DATABASE_URL and any PostgreSQL aliases with the same Production database, or remove the aliases.');
    }
    return productionUrl;
  }

  // Preserve the existing local-development/test aliases. These aliases are
  // deliberately unavailable to deployed Preview and Production selection.
  return productionUrl || aliases[0]?.[1] || '';
}

export function isDatabaseConfigured(env = process.env) {
  return Boolean(getDatabaseUrl(env));
}

/** Query the identity PostgreSQL actually assigned to this connection. */
export async function verifyDatabaseIdentity(client) {
  let row;
  try {
    const result = await client.query(
      'SELECT current_database() AS database_name, current_user AS database_role'
    );
    row = result?.rows?.[0];
  } catch {
    throw configError('Database identity verification failed; database access was blocked.');
  }

  const databaseName = typeof row?.database_name === 'string' ? row.database_name.trim() : '';
  const databaseRole = typeof row?.database_role === 'string' ? row.database_role.trim() : '';
  if (!databaseName || !databaseRole) {
    throw configError('Database identity verification returned incomplete metadata; database access was blocked.');
  }

  const identity = Object.freeze({ databaseName, databaseRole });
  databaseIdentities.set(client, identity);
  return { ...identity };
}

/** Return sanitized identity metadata for an already verified connection. */
export function getVerifiedDatabaseIdentity(client) {
  const identity = databaseIdentities.get(client);
  return identity ? { ...identity } : null;
}

export function getPool() {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }

  if (!pool) {
    const connectionString = getDatabaseUrl();
    const isLocal = /(?:^|@)(?:localhost|127\.0\.0\.1)(?::|\/|$)/.test(connectionString);

    pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 2),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      // pg-pool awaits onConnect before exposing a newly created client, so
      // every query/transaction path is identity-checked before application SQL.
      onConnect: verifyDatabaseIdentity,
    });

    pool.on('error', () => {
      // Driver errors can contain deployment/network details; keep diagnostics
      // free of connection strings and provider-specific error text.
      console.error('[db] idle client error');
    });
  }

  return pool;
}

export async function query(text, params = []) {
  return getPool().query(text, params);
}

export async function ensureSchema() {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }

  if (!schemaPromise) {
    schemaPromise = (async () => {
      const client = await getPool().connect();

      try {
        await client.query('BEGIN');

        await client.query(`
          CREATE TABLE IF NOT EXISTS users (
            id text PRIMARY KEY,
            name text NOT NULL,
            email text NOT NULL UNIQUE,
            phone text,
            password_hash text,
            tier text NOT NULL DEFAULT 'Noir Member',
            credits_inr integer NOT NULL DEFAULT 0,
            points integer NOT NULL DEFAULT 0,
            auth_provider text NOT NULL DEFAULT 'email',
            picture text,
            joined_label text,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions (
            id text PRIMARY KEY,
            user_id text REFERENCES users(id) ON DELETE CASCADE,
            role text NOT NULL DEFAULT 'customer',
            email text,
            expires_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            ip text,
            user_agent text
          )
        `);

        await client.query('CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)');
        await client.query('CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS orders (
            id text PRIMARY KEY,
            razorpay_order_id text UNIQUE,
            razorpay_payment_id text,
            user_id text REFERENCES users(id) ON DELETE SET NULL,
            customer_name text,
            customer_email text,
            customer_phone text,
            items jsonb NOT NULL DEFAULT '[]'::jsonb,
            coupon_code text,
            subtotal_inr integer NOT NULL DEFAULT 0,
            discount_inr integer NOT NULL DEFAULT 0,
            shipping_inr integer NOT NULL DEFAULT 0,
            total_inr integer NOT NULL DEFAULT 0,
            currency text NOT NULL DEFAULT 'INR',
            status text NOT NULL DEFAULT 'pending',
            tracking_number text,
            shipping_address text,
            admin_notes text,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            paid_at timestamptz
          )
        `);

        // Safe upgrades for databases created by an earlier revision.
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS admin_notes text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()');
        await client.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_details jsonb NOT NULL DEFAULT '{}'::jsonb`);
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_order_id bigint');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_order_number text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_reference_number text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_status text');
        await client.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_submission_status text NOT NULL DEFAULT 'none'`);
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_idempotency_key text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_courier text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_tracking_url text');
        await client.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_tracking_events jsonb NOT NULL DEFAULT '[]'::jsonb`);
        await client.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_timeline jsonb NOT NULL DEFAULT '[]'::jsonb`);
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_error_code text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_last_error text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_retry_count integer NOT NULL DEFAULT 0');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_next_retry_at timestamptz');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_submitted_at timestamptz');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS printrove_synced_at timestamptz');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS shopify_order_id text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS shopify_order_name text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS shopify_sync_status text');
        await client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS shopify_last_error text');

        await client.query('CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC)');
        await client.query('CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status)');
        await client.query('CREATE INDEX IF NOT EXISTS orders_email_idx ON orders(lower(customer_email))');
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS orders_razorpay_payment_idx ON orders(razorpay_payment_id) WHERE razorpay_payment_id IS NOT NULL');
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_idx ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL');
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS orders_printrove_order_idx ON orders(printrove_order_id) WHERE printrove_order_id IS NOT NULL');
        await client.query('CREATE INDEX IF NOT EXISTS orders_printrove_sub_status_idx ON orders(printrove_submission_status)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS integration_tokens (
            provider text PRIMARY KEY,
            access_token text,
            refresh_token text,
            expires_at timestamptz,
            refresh_expires_at timestamptz,
            merchant_id text,
            meta jsonb NOT NULL DEFAULT '{}'::jsonb,
            updated_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS printrove_products (
            id text PRIMARY KEY,
            printrove_product_id bigint NOT NULL UNIQUE,
            parent_product_id integer,
            category_id integer,
            name text NOT NULL,
            category text NOT NULL,
            gender text NOT NULL DEFAULT 'Unisex',
            price_inr integer NOT NULL DEFAULT 0,
            base_price numeric(10,2),
            print_cost numeric(10,2),
            total_price numeric(10,2),
            print_type text,
            description text,
            mockup jsonb NOT NULL DEFAULT '{}'::jsonb,
            variants jsonb NOT NULL DEFAULT '[]'::jsonb,
            product_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
            design_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
            publication_status text NOT NULL DEFAULT 'published',
            is_complete boolean NOT NULL DEFAULT true,
            attention_reason text,
            in_stock boolean NOT NULL DEFAULT true,
            stock_count integer NOT NULL DEFAULT 0,
            custom_title text,
            custom_price_inr integer,
            custom_seo_title text,
            custom_seo_description text,
            is_featured boolean NOT NULL DEFAULT false,
            sort_order integer NOT NULL DEFAULT 0,
            shopify_product_id text,
            shopify_product_url text,
            shopify_variant_map jsonb NOT NULL DEFAULT '{}'::jsonb,
            shopify_push_job_id bigint,
            shopify_push_status text,
            shopify_sync_error text,
            is_active boolean NOT NULL DEFAULT true,
            discontinued_at timestamptz,
            source_updated_at timestamptz,
            synced_at timestamptz NOT NULL DEFAULT now(),
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        // Safe upgrades for printrove_products created by an earlier revision.
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS parent_product_id integer');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS category_id integer');
        await client.query(`ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS design_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);
        await client.query(`ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS publication_status text NOT NULL DEFAULT 'published'`);
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS is_complete boolean NOT NULL DEFAULT true');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS attention_reason text');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS in_stock boolean NOT NULL DEFAULT true');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS stock_count integer NOT NULL DEFAULT 0');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS custom_title text');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS custom_price_inr integer');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS custom_seo_title text');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS custom_seo_description text');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS is_featured boolean NOT NULL DEFAULT false');
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0');
        await client.query(`ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS shopify_variant_map jsonb NOT NULL DEFAULT '{}'::jsonb`);
        await client.query('ALTER TABLE printrove_products ADD COLUMN IF NOT EXISTS discontinued_at timestamptz');

        await client.query('CREATE INDEX IF NOT EXISTS printrove_products_active_idx ON printrove_products(is_active, synced_at DESC)');
        await client.query('CREATE INDEX IF NOT EXISTS printrove_products_pub_idx ON printrove_products(publication_status, is_active, sort_order ASC)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS printrove_designs (
            id bigint PRIMARY KEY,
            name text NOT NULL,
            width integer,
            height integer,
            extension text,
            original_url text,
            thumbnail_url text,
            linked_product_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
            raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
            synced_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS printrove_settings (
            id text PRIMARY KEY,
            pricing_mode text NOT NULL DEFAULT 'markup_multiplier',
            markup_multiplier numeric(6,2) NOT NULL DEFAULT 2.50,
            fixed_margin_inr integer NOT NULL DEFAULT 500,
            round_to_99 boolean NOT NULL DEFAULT true,
            shipping_buffer_inr integer NOT NULL DEFAULT 0,
            auto_publish_complete boolean NOT NULL DEFAULT true,
            poll_interval_seconds integer NOT NULL DEFAULT 120,
            last_product_sync_at timestamptz,
            last_product_sync_status text,
            last_product_sync_error text,
            last_order_sync_at timestamptz,
            last_order_sync_status text,
            last_order_sync_error text,
            updated_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query(`
          INSERT INTO printrove_settings (id) VALUES ('default') ON CONFLICT (id) DO NOTHING
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS printrove_sync_logs (
            id text PRIMARY KEY,
            sync_type text NOT NULL,
            status text NOT NULL,
            summary jsonb NOT NULL DEFAULT '{}'::jsonb,
            error_message text,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query('CREATE INDEX IF NOT EXISTS printrove_sync_logs_created_idx ON printrove_sync_logs(created_at DESC)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS webhook_events (
            id text PRIMARY KEY,
            provider text NOT NULL,
            event_type text NOT NULL,
            payload jsonb NOT NULL DEFAULT '{}'::jsonb,
            processed_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query('CREATE INDEX IF NOT EXISTS webhook_events_provider_idx ON webhook_events(provider, processed_at DESC)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS rate_limits (
            key text PRIMARY KEY,
            count integer NOT NULL DEFAULT 0,
            reset_at timestamptz NOT NULL
          )
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS backups (
            id text PRIMARY KEY,
            label text,
            payload jsonb NOT NULL,
            size_bytes integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query('CREATE INDEX IF NOT EXISTS backups_created_idx ON backups(created_at DESC)');

        await client.query(`
          CREATE TABLE IF NOT EXISTS password_reset_otps (
            id text PRIMARY KEY,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            email text NOT NULL,
            otp_hash text NOT NULL,
            expires_at timestamptz NOT NULL,
            attempts integer NOT NULL DEFAULT 0,
            used_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);

        await client.query('CREATE INDEX IF NOT EXISTS password_reset_otps_email_idx ON password_reset_otps(lower(email))');
        await client.query('CREATE INDEX IF NOT EXISTS password_reset_otps_user_idx ON password_reset_otps(user_id, created_at DESC)');
        await client.query('CREATE INDEX IF NOT EXISTS password_reset_otps_expires_idx ON password_reset_otps(expires_at)');

        await client.query('COMMIT');
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* ignore rollback failure */
        }
        schemaPromise = null;
        throw err;
      } finally {
        client.release();
      }
    })();
  }

  return schemaPromise;
}
