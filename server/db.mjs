/**
 * PostgreSQL access for TREVORI.
 *
 * Works with Neon, Supabase, or any hosted Postgres through DATABASE_URL.
 * The schema is created lazily on first use, so no manual migration is needed.
 */
import pg from 'pg';

const { Pool } = pg;

let pool = null;
let schemaPromise = null;

export class DatabaseNotConfiguredError extends Error {
  constructor(message = 'Database is not configured. Set DATABASE_URL on the server.') {
    super(message);
    this.name = 'DatabaseNotConfiguredError';
    this.status = 503;
  }
}

export function getDatabaseUrl() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    ''
  );
}

export function isDatabaseConfigured() {
  return Boolean(getDatabaseUrl());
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
    });

    pool.on('error', (err) => {
      console.error('[db] idle client error:', err.message);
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

        await client.query('CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC)');
        await client.query('CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status)');
        await client.query('CREATE INDEX IF NOT EXISTS orders_email_idx ON orders(lower(customer_email))');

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
