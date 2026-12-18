-- Empty disposable test fixture. Independently transcribed from db.mjs at
-- 1a1e20d and the 002 contract (bc64d223...). No Preview export or backfill.
CREATE TABLE users (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, phone text,
  password_hash text, tier text NOT NULL DEFAULT 'Noir Member', credits_inr integer NOT NULL DEFAULT 0,
  points integer NOT NULL DEFAULT 0, auth_provider text NOT NULL DEFAULT 'email',
  picture text, joined_label text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  id text PRIMARY KEY, user_id text REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'customer', email text, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), ip text, user_agent text
);
CREATE TABLE orders (
  id text PRIMARY KEY, razorpay_order_id text UNIQUE, razorpay_payment_id text,
  user_id text REFERENCES users(id) ON DELETE SET NULL, customer_name text, customer_email text,
  customer_phone text, items jsonb NOT NULL DEFAULT '[]', coupon_code text,
  subtotal_inr integer NOT NULL DEFAULT 0, discount_inr integer NOT NULL DEFAULT 0,
  shipping_inr integer NOT NULL DEFAULT 0, total_inr integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'INR', status text NOT NULL DEFAULT 'pending',
  tracking_number text, shipping_address text, admin_notes text, paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  total_paise integer NOT NULL DEFAULT 0, payment_status text NOT NULL DEFAULT 'pending',
  refund_status text NOT NULL DEFAULT 'none', refunded_paise integer NOT NULL DEFAULT 0,
  lifecycle_state text NOT NULL DEFAULT 'CREATED', shipping_details jsonb NOT NULL DEFAULT '{}',
  idempotency_key text, printrove_submission_status text NOT NULL DEFAULT 'none',
  printrove_order_id bigint, printrove_order_number text, printrove_reference_number text,
  printrove_status text, printrove_idempotency_key text, printrove_tracking_url text, printrove_courier text,
  printrove_tracking_events jsonb NOT NULL DEFAULT '[]', printrove_timeline jsonb NOT NULL DEFAULT '[]',
  printrove_error_code text, printrove_last_error text, printrove_retry_count integer NOT NULL DEFAULT 0,
  printrove_next_retry_at timestamptz, printrove_submitted_at timestamptz, printrove_synced_at timestamptz,
  shopify_order_id text, shopify_order_name text, shopify_sync_status text, shopify_last_error text
);
CREATE UNIQUE INDEX orders_razorpay_payment_idx ON orders(razorpay_payment_id) WHERE razorpay_payment_id IS NOT NULL;
CREATE UNIQUE INDEX orders_idempotency_idx ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX orders_printrove_order_idx ON orders(printrove_order_id) WHERE printrove_order_id IS NOT NULL;
CREATE TABLE refunds (
  id text PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE, payment_id text NOT NULL,
  provider_refund_id text, amount_paise integer NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL DEFAULT 'requesting', speed text NOT NULL DEFAULT 'normal',
  reason text, requested_by text, idempotency_key text, provider_payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX refunds_provider_id_idx ON refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE UNIQUE INDEX refunds_idempotency_idx ON refunds(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE webhook_events (
  id text PRIMARY KEY, provider text NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
  processed_at timestamptz, status text NOT NULL DEFAULT 'received', attempts integer NOT NULL DEFAULT 0,
  last_error text, locked_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE printrove_products (
  id text PRIMARY KEY, printrove_product_id bigint NOT NULL UNIQUE, product_payload jsonb NOT NULL DEFAULT '{}',
  publication_status text NOT NULL DEFAULT 'published', is_active boolean NOT NULL DEFAULT true,
  is_complete boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0,
  synced_at timestamptz NOT NULL DEFAULT now(), custom_price_inr integer, total_price numeric(10,2),
  in_stock boolean NOT NULL DEFAULT true, shopify_variant_map jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE integration_tokens (
  provider text PRIMARY KEY, access_token text, refresh_token text, expires_at timestamptz,
  refresh_expires_at timestamptz, merchant_id text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE printrove_sync_logs (
  id text PRIMARY KEY, sync_type text NOT NULL, status text NOT NULL, summary jsonb NOT NULL DEFAULT '{}',
  error_message text, created_at timestamptz NOT NULL DEFAULT now()
);
-- Additional non-payment dependencies formerly provisioned by global dispatch.
CREATE TABLE rate_limits (key text PRIMARY KEY, count integer NOT NULL DEFAULT 0, reset_at timestamptz NOT NULL);
CREATE TABLE password_reset_otps (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL, otp_hash text NOT NULL, expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE backups (
  id text PRIMARY KEY, label text, payload jsonb NOT NULL, size_bytes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
