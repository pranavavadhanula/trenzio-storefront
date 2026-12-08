# 01 — Current Architecture (Verified Audit)

Audit date: 8 December 2026.
Working tree at audit time: **clean** (latest commit `52369bd`).
No application files were modified to produce this document.

---

## 1. What the project is

This is **not** a white-label platform and **not** a Shopify-hosted theme. It is a custom, single-tenant e-commerce application:

- A **React 18 + Vite 5 single-page app**.
- A **custom Node.js API** written directly on Node's `http` module.
- **PostgreSQL** for users, sessions, orders, rate limits, backups, and password-reset codes.
- Direct integrations with **Shopify Storefront API**, **Razorpay**, **Printrove**, **OpenAI**, and email providers.
- Deployed on **Vercel**, with the API wrapped as a serverless function.

```text
Browser
  │
  ▼
React 18 + Vite 5 SPA
  ├── React Router 7
  ├── Tailwind CSS 3.4
  ├── Three.js / React Three Fiber / Drei
  ├── MediaPipe Pose (camera try-on)
  └── fetch('/api/*')
        │
        ▼
Custom Node API
  ├── server/index.mjs          standalone server
  ├── server/vitePluginApi.ts   dev/preview middleware
  ├── server/apiRouter.mjs      shared route logic (~1,255 lines)
  ├── api/index.mjs             Vercel serverless wrapper
  ├── server/auth.mjs           scrypt + Postgres sessions
  ├── server/db.mjs             schema + pg pool
  ├── server/razorpay.mjs       order creation + HMAC verification
  ├── server/pricing.mjs        coupon/shipping/total maths
  ├── server/printrove.mjs      catalog + design reads
  ├── server/mailer.mjs         SMTP / Resend OTP email
  └── server/backup.mjs         snapshots + JSON export
        │
        ▼
PostgreSQL (Neon / Supabase / any host)
```

---

## 2. Frontend

| Area | Current implementation |
|---|---|
| Framework | React 18.3, TypeScript 5.6, Vite 5 |
| Routing | React Router 7, all routes declared in `src/App.tsx` |
| Styling | Tailwind CSS 3.4 with a custom `trevori` palette in `tailwind.config.js` |
| Fonts | Cormorant Garamond + Inter, loaded from Google Fonts in `index.html` |
| State | React Context in `src/context/ShopContext.tsx` |
| Cart | `localStorage` key `trevori_cart` (legacy `trenzio_cart` fallback) |
| Wishlist | `localStorage` key `trevori_wishlist` (legacy `trenzio_wishlist` fallback) |
| SEO | SPA only: one `index.html`, no per-route titles or metadata |
| Accessibility | Some reduced-motion and fallbacks; no systematic audit |

**Routes currently live in `src/App.tsx`:**

`/`, `/lookbook`, `/collections`, `/collections/:category`, `/products/:id`, `/product/:id`, `/cart`, `/order-confirmed`, `/wishlist`, `/about`, `/contact`, `/try-on`, `/login`, `/signup`, `/account`, `/dashboard`, `/admin`, `/admin/login`, `/ai-stylist`, and a catch-all `*`.

**Code size:** 69 TypeScript/TSX files. 15 pages. Component groups: `ai`, `auth`, `home`, `studio`, `wardrobe`.

**High-value reusable UI:** `Navbar`, `Footer`, `CartDrawer`, `WishlistDrawer`, `SearchModal`, `ProductCard`, `ProductGrid`, `CatalogFilters`, `SizingModal`, AI chat components, `WardrobeExperience`, `WardrobeScene`, `VirtualTryOnPage`, `RealisticClothEngine`.

**3D wardrobe:** `src/components/wardrobe/WardrobeExperience.tsx` and `WardrobeScene.tsx` already implement a Three.js/R3F/Drei scene, lazy-loaded from `HomePage.tsx`. They include WebGL detection, a grid fallback, reduced-motion support, and IntersectionObserver activation. This is the strongest asset for the 3D goal.

**Virtual try-on:** `VirtualTryOnPage.tsx` + `RealisticClothEngine.tsx` use MediaPipe Pose, camera access, canvas compositing, and WebGL. This is web-only and must not be ported to mobile in the first release.

---

## 3. Backend and API

The backend is custom Node.js, not NestJS/Django/Express.

| File | Role |
|---|---|
| `server/apiRouter.mjs` | Shared request router for auth, orders, admin, Printrove, backups, cron |
| `server/index.mjs` | Standalone production server: serves `dist/` and handles `/api/*` |
| `server/vitePluginApi.ts` | Vite dev/preview middleware; also holds AI, cart-verify, order-lookup routes |
| `api/index.mjs` | Vercel wrapper that normalises `__apiPath` and calls `handleApiRequest` |
| `vercel.json` | Rewrites `/api/*`, SPA fallback, security headers, daily backup cron |

**Routes handled by the shared router (`server/apiRouter.mjs`):**

| Group | Endpoints |
|---|---|
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/google`, `POST /api/auth/logout`, `GET /api/auth/me`, `PATCH /api/auth/profile`, `POST /api/auth/password`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` |
| Orders / payments | `GET /api/orders`, `POST /api/razorpay/create-order`, `POST /api/razorpay/verify` |
| Admin | `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`, `GET/PATCH /api/admin/orders`, `GET /api/admin/stats`, `GET /api/admin/customers`, `GET /api/admin/designs`, `GET/POST /api/admin/backups`, `GET /api/admin/export` |
| Printrove | `GET /api/printrove/products`, `GET /api/printrove/designs`, `POST/GET /api/printrove/sync` |
| Cron | `GET/POST /api/cron/backup` |

**Routes that exist only in the Vite middleware / standalone server, not in the production shared router:**

- `POST /api/ai/chat`
- `POST /api/ai/vision`
- `POST /api/cart/verify`
- `GET /api/orders?q=` order lookup (the shared router instead has a session-based `GET /api/orders`)

This means the AI and cart-verify endpoints **404 in production** through `api/index.mjs`. The AI client silently falls back to client-side logic, which hides the gap.

---

## 4. Database and authentication

**Database:** PostgreSQL via `pg`, lazy schema creation in `server/db.mjs`.

| Table | Purpose |
|---|---|
| `users` | Customer profile + scrypt password hash |
| `sessions` | Hashed session tokens, role (`customer` / `admin`), expiry |
| `orders` | Razorpay order, line items, totals, status, tracking, address, notes |
| `rate_limits` | Database-backed fixed-window throttling |
| `backups` | In-database JSON snapshots (latest 14 kept) |
| `password_reset_otps` | Hashed, expiring OTP codes |

**Authentication:**

- Passwords hashed with `scrypt` (per-user salt, timing-safe compare).
- Session tokens are random 256-bit values, stored **hashed** (SHA-256) in Postgres.
- Web cookie: `trevori_session`, `HttpOnly`, `SameSite=Strict`, `Secure` in production, 7-day lifetime.
- Admin credentials come from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; compared with a timing-safe equality.
- Rate limiting is database-backed and works across serverless instances.
- Google sign-in uses the **implicit token flow** (`response_type=token`) with a hardcoded client ID.
- Password reset sends a 6-digit OTP through SMTP or Resend.

**Mobile implication:** native apps cannot rely on `SameSite=Strict` browser cookies. The website should keep cookies; mobile needs a bearer/refresh-token path with its own session records.

---

## 5. Integrations

### Shopify
- `src/services/shopify.ts` calls the Storefront GraphQL API.
- API version is pinned to `2024-07`.
- **`2024-07` is retired.** As of December 2026, Shopify's supported versions are `2026-01`, `2026-04`, `2026-07`, and `2026-10` (latest stable). Shopify silently "falls forward" a retired version to the oldest supported one, so the app is already being served by `2026-01` and will change behaviour when that version retires on **16 January 2027**.
- Store domain and a Storefront token fallback are hardcoded in source (`src/services/shopify.ts:11-12`).
- Only `fetchShopifyProducts()` is used; Shopify checkout/customer helpers are dead code.
- Fetch is limited to 30 products; variant mapping is simplistic.

### Printrove
- `server/printrove.mjs` reads products, variants, mockups, and designs.
- Token is server-side via environment variables; a previous live JWT was committed historically (README warns to rotate it).
- 30-second in-memory cache; for every product it makes a **separate sequential detail request**, up to 5 pages × 20 products. This can take tens of seconds and is a serverless timeout risk.
- **No order creation or fulfillment integration**; Printrove is catalog-only today.

### Razorpay
- Server creates the Razorpay order and recomputes coupon/shipping/total in `server/pricing.mjs`.
- Browser opens Razorpay Checkout and posts the signature to `/api/razorpay/verify`.
- Server verifies the HMAC with `RAZORPAY_KEY_SECRET`.
- **No webhook handler** despite `RAZORPAY_WEBHOOK_SECRET` being defined.
- **Price-trust gap:** the server recomputes totals but still trusts the client-supplied `unitPriceINR` (`server/apiRouter.mjs:736, 764`). A tampered client can lower the price.

### AI
- `server/vitePluginApi.ts` and `server/index.mjs` can call `processStylistQuery` / `analyzeFashionImage`.
- Production shared router does not expose these routes.
- The browser can store a user-supplied OpenAI key in `localStorage` (`trevori_openai_api_key`), and `VITE_OPENAI_API_KEY` would ship to the browser if set.
- AI chat/vision is therefore not a reliable production feature yet.

---

## 6. Commerce flow today

### Product
- Products are fetched from Shopify and Printrove, merged, and deduplicated in `ShopContext`.
- `src/data/products.ts` is intentionally empty (`PRODUCTS: Product[] = []`).
- Invalid product IDs fall back to `products[0]` instead of showing "not found".
- Currency switching is display-only; checkout is always INR.

### Cart
- Local `localStorage` only.
- Line item identity = product + size + colour.
- No server cart, no stock reservation, no cross-device sync.

### Checkout
- Razorpay only, implemented in `CartPage`, `CartDrawer`, `ProductDetailPage` (Buy Now), and `VirtualTryOnPage`.
- **No shipping-address form.** The order API accepts `shippingAddress`, but the current checkout does not collect it.
- Coupons are duplicated in `src/data/coupons.ts` and `server/pricing.mjs`.
- No idempotency key; retries or double-clicks can duplicate orders.

### Orders
- Admin console reads and updates real orders.
- **Customer dashboard shows fake/empty orders:** `const orders: Order[] = []` in `src/pages/DashboardPage.tsx:172`; addresses and returns are hardcoded.
- No order-detail endpoint, invoice generation, or fulfillment automation.

---

## 7. Environment and deployment

**Local `.env` keys present at audit time:** only Shopify (domain + token) and Printrove (token + refresh token + merchant ID). No `DATABASE_URL`, Razorpay keys, or admin credentials locally, so local auth/checkout cannot be exercised without adding them.

**Keys used by the app (from `.env.example`):**

- Shopify: `VITE_SHOPIFY_STORE_DOMAIN`, `VITE_SHOPIFY_STOREFRONT_TOKEN`
- Razorpay: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- Printrove: `PRINTROVE_API_TOKEN`, `PRINTROVE_REFRESH_TOKEN`, `PRINTROVE_MERCHANT_ID`
- Postgres: `DATABASE_URL`, `PG_POOL_MAX`
- Admin: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CRON_SECRET`, `ALLOW_INSECURE_COOKIES`
- Email: `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `SMTP_*`, `RESEND_API_KEY`, `EMAIL_FROM`
- AI: `OPENAI_API_KEY`

**Deployment:** Vercel.
- `vercel.json` rewrites `/api/:path*` to `api/index.mjs` and all other paths to `index.html`.
- Vercel Cron calls `/api/cron/backup` daily at 03:00 UTC.
- GitHub Actions `.github/workflows/db-backup.yml` runs a daily `pg_dump` artifact backup.

---

## 8. Current health summary

| Area | Status |
|---|---|
| TypeScript | ✅ `npx tsc --noEmit` passes |
| Production build | ✅ `dist/` exists from a recent build (8 Dec 2026, 13:18) |
| Automated tests | ❌ `server/testSuite.mjs` is broken: it imports `.js` paths that do not exist (`src/services/aiEngine.js`, `src/data/orders.js`, `src/data/policies.js` are TypeScript) and there is no `test` script |
| Lint | ❌ No ESLint config or script |
| Git hygiene | ✅ Working tree clean; baseline is committed |
| Secrets | ⚠️ Hardcoded Shopify fallback token and Google client ID; client-side OpenAI key path |
| Mobile readiness | ❌ Cookie-only auth; no catalog/order/address APIs for mobile |
| SEO readiness | ❌ SPA only; no per-route metadata, sitemap, or JSON-LD |
| 3D readiness | ✅ Wardrobe exists, is lazy-loaded, and has a grid fallback |
| Admin | ✅ Real API-backed order/customer/backup console |
| Payments | ✅ Working Razorpay create/verify; ❌ no webhook, idempotency, or address |
| AI | ⚠️ Works in dev; missing from production router; unsafe client key path |
| Printrove | ⚠️ Catalog reads work; slow sync; no fulfillment orders |
| Node version | ⚠️ Local Node v26; pin an LTS (e.g. Node 22) for reproducible builds |

---

## 9. What this means for migration

- The **backend is reusable**. It is custom, so there is no platform lock-in.
- The **frontend is portable** but not directly reusable as Next.js pages; JSX, Tailwind, and components can be carried over with `'use client'`, `next/link`, and `next/image`.
- The **3D wardrobe is already built** and is the easiest part of the goal.
- The **hard parts** are auth parity for mobile, server-side pricing, shipping addresses, real order history, SEO, and Printrove sync limits.
- The **existing Vite app must stay live** until the Next.js checkout reaches parity.
