# TRENZIO Atelier — Ultra-Luxury Fashion Storefront

An ultra-premium, runway-inspired headless e-commerce storefront designed for international direct-to-consumer (DTC) clothing brands.

---

## Key Features

1. **Haute Couture Aesthetic**:
   - Editorial high-fashion typography (`Cormorant Garamond` & `Plus Jakarta Sans`).
   - Muted obsidian & gold palette with fluid micro-interactions.
   - Dual-image hover transitions (lifestyle editorial to close-up fabric weave).

2. **International Commerce Ready**:
   - **Multi-Currency Engine**: Instant live switching across **USD ($), EUR (€), GBP (£), JPY (¥), CAD (CA$), AUD (AU$)**.
   - **Free Shipping Threshold Bar**: Real-time calculation showing how much is left to unlock complimentary express courier shipping.
   - **Pre-Calculated Duties & Taxes (DDP)** indicators for overseas shoppers.

3. **Interactive Editorial Features**:
   - **Runway Digital Lookbook**: Interactive slide-out showcasing styled looks and allowing customers to inspect each individual piece in that look.
   - **Interactive Sizing & Dimension Guide**: Instant toggle between **Centimeters (cm)** and **Inches (in)**, with international size conversion charts (US, UK, EU, JP).
   - **Glassmorphism Bag Drawer**: Frosted blur cart drawer with quantity steppers and promo code application.

4. **Shopify + Razorpay Integration**:
   - Production-ready GraphQL client for catalog & customer data in `src/services/shopify.ts`.
   - On-site Razorpay checkout (`src/services/razorpay.ts`) with server-side order creation and HMAC signature verification — customers never leave the site.

---

## Quickstart

### 1. Run Locally
```bash
npm install
npm run dev
```
Open [http://localhost:5173](http://localhost:5173) in your browser.

### 2. Connect Your Real Shopify Store
Add the Storefront API values to your **server** environment:
```env
SHOPIFY_STORE_DOMAIN="your-store-name.myshopify.com"
SHOPIFY_STOREFRONT_TOKEN="your_storefront_access_token_here"
SHOPIFY_API_VERSION="2026-10"
```

These are server-only. The browser calls `/api/shopify/graphql` and never receives the token.

To get your Storefront token in Shopify:
1. Go to **Shopify Admin > Settings > Apps and sales channels > Develop apps**.
2. Click **Create an app** -> Name it "Custom Headless Storefront".
3. Under **Configuration > Storefront API integration**, grant `read_products`, `write_checkouts`, and `read_product_listings`.
4. Install the app and copy your **Storefront API access token**.

### 3. Connect Razorpay (direct, on-site checkout)

Payments run through Razorpay directly on the site — no redirect to Shopify checkout.

1. In the [Razorpay Dashboard](https://dashboard.razorpay.com) go to **Settings → API Keys** and generate a key pair.
2. Add the keys to your local `.env` (never commit them):
   ```env
   RAZORPAY_KEY_ID="rzp_live_xxxxxxxx"
   RAZORPAY_KEY_SECRET="your_key_secret"
   ```
3. Make sure **Payment Capture** is set to **Automatic** in Razorpay settings (we do not capture manually).
4. In the Razorpay Dashboard, add your production domain under **Settings → Payment Methods / Website**.

How it works:
- `POST /api/razorpay/create-order` creates the order server-side (amount in paise) and returns only the public `keyId`.
- The browser opens Razorpay Checkout (`checkout.js`) with that order.
- `POST /api/razorpay/verify` validates the returned `razorpay_signature` with HMAC-SHA256 using the key secret.
- On success the bag is cleared and the customer lands on `/order-confirmed`.

Endpoints live in `server/razorpay.mjs` and are exposed through:
- the Vite dev/preview middleware (`server/vitePluginApi.ts`),
- the standalone Node server (`server/index.mjs`, `npm start`),
- Vercel Serverless Functions (`api/razorpay/*`) for production deploys.

`RAZORPAY_KEY_SECRET` is server-only. Never prefix it with `VITE_` — that would ship it to the browser.

> **Security note:** the server now recomputes coupons, shipping and the payable total from the submitted line items (`server/pricing.mjs`), so the browser cannot change the coupon or shipping maths. Unit prices are still supplied by the catalog client; before scaling, resolve each `productId` against Shopify/Printrove on the server as well.

---

## Accounts, Orders, Admin & Backups

Customer accounts, sessions and orders live in **Postgres**. The browser never stores passwords or session tokens.

### 1. Create the database

Use [Neon](https://neon.tech), [Supabase](https://supabase.com), or any hosted Postgres. Copy the pooled connection string into `DATABASE_URL`. Tables are created automatically on first request:

| Table | Purpose |
| --- | --- |
| `users` | Customer profiles and scrypt password hashes |
| `sessions` | Hashed session tokens, role (`customer` / `admin`), expiry |
| `orders` | Every Razorpay order: pending, paid, fulfilment status, tracking |
| `rate_limits` | Login/registration throttling shared across serverless instances |
| `backups` | In-database snapshots (latest 14 kept) |

### 2. Configure the owner console

Add these server-only variables locally and in Vercel:

```env
DATABASE_URL="postgresql://..."
ADMIN_EMAIL="you@yourdomain.com"
ADMIN_PASSWORD="a long unique password"
CRON_SECRET="a long random string"
```

The owner console is at **`/admin`**. It is not linked from the storefront, is excluded from search engines, and every admin API rejects requests without an owner session cookie. There are no hardcoded passkeys or client-side bypasses.

Owner capabilities:
- Live order feed (pending → paid → processing → dispatched → delivered), tracking numbers, shipping address, private notes.
- Registered customer list (never password hashes).
- Catalog and Printrove artwork/sync.
- Manual database snapshots and a JSON export.

### 3. How authentication works

- Passwords are hashed with **scrypt** (per-user salt) in `server/auth.mjs`.
- Login/registration are rate-limited in Postgres by IP and email.
- Sessions are random 256-bit tokens stored **hashed** in Postgres and delivered as `HttpOnly`, `SameSite=Strict`, `Secure` cookies.
- Password changes require the current password and revoke every other session.
- Admin login compares `ADMIN_EMAIL` / `ADMIN_PASSWORD` from the environment with a timing-safe comparison.
- Cross-site state-changing requests are rejected (origin check + SameSite cookies).

### 4. Orders

`POST /api/razorpay/create-order` now:
1. validates the line items,
2. recomputes coupon/shipping/total on the server,
3. creates the Razorpay order,
4. inserts a `pending` row in `orders` (with the logged-in customer when available).

`POST /api/razorpay/verify` checks the HMAC signature and marks the row `paid`. The customer sees the human-readable `TRV-...` order id on `/order-confirmed`.

### 5. Backups

Three layers are available:
1. **Provider PITR** — enable point-in-time restore in Neon/Supabase (recommended).
2. **Vercel Cron** — `vercel.json` calls `GET /api/cron/backup` daily at 03:00 UTC, protected by `CRON_SECRET`. It writes a snapshot to the `backups` table.
3. **Off-site pg_dump** — `.github/workflows/db-backup.yml` runs daily (and on demand) and uploads a custom-format dump as a GitHub Actions artifact. Add `DATABASE_URL` under **GitHub → Settings → Secrets and variables → Actions**.

You can also create a snapshot or download a JSON export from **Admin → Data & settings**.

> **Rotate the Printrove token.** An earlier revision committed a live Printrove JWT to `server/printrove.mjs`. It has been removed from the code, but rotate it in the Printrove dashboard and update `PRINTROVE_API_TOKEN` in Vercel.

---

## Deploying to Production Internationally

You can deploy this site in 2 minutes:
1. Push this project to GitHub.
2. Import the repository into [Vercel](https://vercel.com) or [Netlify](https://netlify.com).
3. Connect your custom `.com` domain.
