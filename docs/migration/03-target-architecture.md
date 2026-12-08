# 03 — Target Architecture and Backend Decision

This document answers one question first: **can Next.js Route Handlers safely replace the custom Node API for the first release?**

Short answer: **yes for the commerce API**, with two exceptions that need background processing. A separate Node service is not required on day one.

---

## 1. Target architecture

```text
                         ┌─────────────────────────────┐
  Browser ──────────────►│ Next.js website             │
                         │  App Router + TypeScript    │
                         │  SEO product/collection     │
                         │  cart, auth, checkout UI    │
                         │  3D wardrobe                │
                         └──────────────┬──────────────┘
                                        │ same-origin /api
                                        │ HttpOnly cookie
                                        ▼
  Expo app ─────────────► ┌─────────────────────────────┐
  (iOS + Android)         │ Shared API                  │
  Bearer token            │  Next Route Handlers /api/v1│
                          │  auth, catalog, cart quote, │
                          │  orders, payments, admin    │
                          └───────┬─────────┬───────────┘
                                  │         │
                          ┌───────▼───┐ ┌───▼──────────┐
                          │ Postgres  │ │ Shopify      │
                          │           │ │ Printrove    │
                          │           │ │ Razorpay     │
                          │           │ │ Email/OpenAI │
                          └───────────┘ └──────────────┘
```

**Principles:**

1. One source of truth for business logic.
2. One user/order database.
3. Web uses HttpOnly cookies; mobile uses bearer/refresh tokens.
4. Secrets stay server-side.
5. Slow jobs do not run inside a customer request.

---

## 2. Repository layout

### During migration (recommended)

Keep the existing project exactly where it is. Add new folders beside it:

```text
trevori-storefront/
├── src/                     # existing Vite app — untouched
├── server/                  # existing Node API core — hardened in place
├── api/                     # existing Vercel wrapper — untouched
├── public/                  # existing assets — untouched
├── docs/                    # this documentation
├── next-web/                # NEW Next.js App Router website
├── mobile/                  # NEW Expo app
└── packages/
    ├── shared/              # NEW types, pricing, coupons, validation
    └── api-client/          # NEW typed client for web + mobile
```

### After cutover (later, not now)

Only move folders once the Next.js site is fully functional and the Vite app has been kept as a rollback for a stable period.

```text
trevori-storefront/
├── apps/
│   ├── web/                 # Next.js
│   └── mobile/              # Expo
├── services/
│   └── api/                 # shared API core
├── packages/
│   ├── shared/
│   └── api-client/
└── legacy/
    └── web-vite/            # old Vite app, retained for rollback
```

---

## 3. Next.js Route Handlers decision

### 3.1 What Route Handlers handle well

Use the **Node.js runtime** (`export const runtime = 'nodejs'`) for all API routes. These are safe:

| Requirement | Why it works |
|---|---|
| Register / login / logout / me / profile / password / OTP | Node APIs (`crypto.scrypt`), `pg`, and cookie setting work in route handlers |
| Admin login and admin CRUD | Same cookie/session model |
| Shopify catalog reads | Outbound `fetch`; small responses |
| Product detail | Outbound `fetch`; small responses |
| Cart quote / price validation | Pure server logic + catalog lookup |
| Order creation | `pg` insert + Razorpay `fetch` |
| Razorpay signature verification | `crypto.createHmac` |
| Razorpay webhook | `await req.text()` preserves the raw body for HMAC |
| Mobile bearer auth | Read `Authorization` header; return JSON |
| CORS for mobile | Set headers + handle `OPTIONS` |
| Address CRUD | `pg` |
| Order history / detail | `pg` |

### 3.2 Where the platform limits bite

| Operation | Limit | Consequence | Recommendation |
|---|---|---|---|
| AI vision | Serverless request body limit is **4.5 MB** on Vercel; current code accepts up to 10 MB | Large base64 images fail before the handler runs | Downscale to <1 MB client-side, or upload to object storage and pass a URL |
| AI chat/vision duration | Function duration limits (roughly 10–60s on Hobby; up to 300s on Pro) | Slow OpenAI calls can time out | Stream responses; add a timeout; consider a worker for heavy vision |
| Printrove full sync | One sequential detail request per product, up to 5 pages × 20 = 100 products | Can take tens of seconds; 30s in-memory cache does not survive serverless | Move full sync to a scheduled background job; read the cached result from Postgres |
| In-memory caches | Not shared across serverless invocations | Cache misses, repeated upstream calls | Use Postgres or a KV store for shared cache |
| DB connections | Each instance has its own pool | Too many instances can exhaust connections | Use the provider's pooled connection string; keep `PG_POOL_MAX` small (2) |
| Long-lived workers | Serverless functions are not workers | No reliable background queue | Use Vercel Cron, a queue, or a small worker for sync/fulfillment |

### 3.3 Verdict

**Do not build a separate Node API service for the first release.** Next.js Route Handlers can serve the entire commerce surface safely if:

1. Business logic lives in framework-agnostic modules under `server/`, not inside route files.
2. Route Handlers are thin adapters that call those modules.
3. Printrove full sync and heavy AI vision run as background jobs, not in the request path.
4. The database uses a pooled connection string.
5. Images are downscaled or uploaded before analysis.

Keep the existing `server/` modules. This gives a clean escape hatch: if Printrove sync or AI vision later needs a long-running worker, add a small service for **those jobs only** — not a duplicate auth/order API.

> This is the "explain why before implementing" condition. A separate full API service is **not** necessary now. A separate background worker may become necessary for Printrove sync and AI vision; that will be proposed separately, with measurements.

---

## 4. API surface for web + mobile

Introduce `/api/v1` while keeping the old endpoints during transition.

```text
GET    /api/v1/health
GET    /api/v1/config

GET    /api/v1/products
GET    /api/v1/products/:id
GET    /api/v1/collections
GET    /api/v1/collections/:slug

POST   /api/v1/auth/register
POST   /api/v1/auth/login
POST   /api/v1/auth/google
POST   /api/v1/auth/mobile/login
POST   /api/v1/auth/refresh
POST   /api/v1/auth/logout
GET    /api/v1/auth/me
PATCH  /api/v1/auth/profile
POST   /api/v1/auth/password
POST   /api/v1/auth/forgot-password
POST   /api/v1/auth/reset-password

POST   /api/v1/checkout/quote
POST   /api/v1/orders
GET    /api/v1/orders
GET    /api/v1/orders/:id
POST   /api/v1/payments/razorpay/verify
POST   /api/v1/payments/razorpay/webhook

GET    /api/v1/addresses
POST   /api/v1/addresses
PATCH  /api/v1/addresses/:id
DELETE /api/v1/addresses/:id

GET    /api/v1/admin/orders
PATCH  /api/v1/admin/orders/:id
GET    /api/v1/admin/stats
GET    /api/v1/admin/customers
GET    /api/v1/admin/designs
GET    /api/v1/admin/backups
POST   /api/v1/admin/backups
GET    /api/v1/admin/export
POST   /api/v1/cron/backup
```

**Critical rule:** `checkout/quote` validates product IDs, prices, coupons, shipping, and stock on the server. Both web and mobile call it before opening Razorpay. Never trust client prices.

---

## 5. Next.js website

**Stack:** current stable Next.js, App Router, TypeScript, Node runtime for API routes.

**Keep for parity:** React, Tailwind 3.4 palette, Cormorant Garamond + Inter, existing component styling.

**Rendering strategy:**

- Server Components: home, collections, product, about, contact, policies.
- Client Components: cart, auth forms, 3D wardrobe, AI chat, image zoom, Razorpay checkout.
- `generateMetadata()` for product/collection SEO.
- ISR/`revalidate` for catalog pages.
- `next/image` for product images.
- `next/font/google` for fonts.
- JSON-LD Product/Offer/Breadcrumb.
- `sitemap.ts`, `robots.ts`, canonical URLs, Open Graph images.
- Redirect `/product/:id` → `/products/:id` and `/dashboard` → `/account`.

**3D wardrobe:**

- Add `'use client'` to `WardrobeExperience` and `WardrobeScene`.
- Load with `next/dynamic(..., { ssr: false })`.
- Replace `react-router-dom` `Link` with `next/link`.
- Keep it web-only.
- Upgrade `@react-three/fiber`/`drei` for React 19, or pin compatible versions.
- Keep the grid fallback and reduced-motion handling.

**Admin:** keep the legacy Vite `/admin` during migration. Do not port it until customer commerce is stable.

---

## 6. Expo mobile app

**Stack:**

- Expo + React Native + TypeScript.
- Expo Router.
- TanStack Query for server data.
- Zustand or Context for local cart.
- `expo-secure-store` for tokens.
- `AsyncStorage` for cart/wishlist.
- `expo-image` for product images.
- `react-native-razorpay` in an Expo development build (not Expo Go).
- EAS Build/Submit.

**MVP screens:** onboarding, home, collections, product detail, search/filter, cart, checkout with address, Razorpay payment, order confirmation, login/signup/Google, account, order history, wishlist.

**Reuse rule:** share **types, pricing, coupon rules, validation, and API client** — not JSX. React Native does not render HTML.

**Do not port** the MediaPipe try-on or the Three.js wardrobe to mobile in the first release.

---

## 7. Shared packages

### `packages/shared`
- `Product`, `Variant`, `CartItem`, `Order`, `Address`, `User` types.
- Coupon rules and pricing calculation.
- Shipping threshold and tax rules.
- Zod validation schemas.
- Category/collection definitions.
- Currency formatting.

### `packages/api-client`
- Typed `fetch` wrapper.
- Auth abstraction (cookie on web, bearer on mobile).
- Endpoints for products, cart quote, orders, addresses, payments.
- Used by both Next.js and Expo.

This prevents the website and mobile app from drifting apart.

---

## 8. Authentication and payments for two clients

### Authentication
- **Web:** keep `trevori_session` HttpOnly cookie. Existing users keep working.
- **Mobile:** add `POST /api/v1/auth/mobile/login` returning an opaque access token + refresh token.
  - Store refresh token in `expo-secure-store`.
  - Short-lived access token; rotate refresh token on use.
  - Extend `sessions` with `client_type`, `refresh_token_hash`, `last_used_at`.
- Keep one `users` table and one session system.
- **Google:** move from implicit flow to authorization code + PKCE; mobile uses `expo-auth-session`.

### Payments
- **Web:** Razorpay Checkout.js.
- **Mobile:** `react-native-razorpay` in a development build.
- Both call the same server endpoints for order creation and verification.
- Add a Razorpay webhook so payment status is correct even if the client closes.
- Add an idempotency key per checkout attempt.
- Resolve prices server-side.

### Addresses
- New `addresses` table and CRUD API.
- Required before order creation on both platforms.

### Cart
- MVP: local cart on each platform using the same line-item format.
- Later: optional server cart for cross-device sync.

### Orders
- Real order history on the website dashboard.
- `GET /api/v1/orders/:id` for web and mobile.
- Status timeline and tracking.
- Printrove fulfillment automation only after confirming their order API.

---

## 9. Environment variables

| Current | Target |
|---|---|
| `VITE_SHOPIFY_*` | `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_STOREFRONT_TOKEN` (server), plus `NEXT_PUBLIC_*` only for genuinely public values |
| `VITE_OPENAI_API_KEY` | Remove; `OPENAI_API_KEY` server-only |
| `RAZORPAY_*` | Keep server-only; mobile receives only the public key ID from the server |
| `PRINTROVE_*` | Keep server-only |
| `DATABASE_URL` | Keep server-only; use pooled connection string |
| `ADMIN_*`, `CRON_SECRET` | Keep server-only |
| — | `EXPO_PUBLIC_API_URL` for the mobile API base URL |

Rule: if a value grants spending, signing, database, or admin access, it must never be prefixed with `NEXT_PUBLIC_` or `EXPO_PUBLIC_`.
