# 02 — Security Findings and Risk Register

Audit date: 8 December 2026.
No secrets are reproduced in this document.

---

## A. Security findings

### A1. Hardcoded Shopify Storefront token fallback — **High**

**Where:** `src/services/shopify.ts:11-12`

```ts
storeDomain: import.meta.env.VITE_SHOPIFY_STORE_DOMAIN || '1wjf10-4s.myshopify.com',
storefrontAccessToken: import.meta.env.VITE_SHOPIFY_STOREFRONT_TOKEN || '<token>',
```

Storefront tokens are designed to be public, but a hardcoded fallback means the source is tied to one store and the token cannot be rotated without a code change. Remove the fallback so the app fails closed when the environment is missing.

**Fix:** require `VITE_SHOPIFY_STORE_DOMAIN` and `VITE_SHOPIFY_STOREFRONT_TOKEN`; show a clear configuration error instead of silently using a built-in token. Rotate the token in Shopify.

---

### A2. Retired Shopify API version — **High (time-sensitive)**

**Where:** `src/services/shopify.ts:13` (`apiVersion: '2024-07'`)

As of December 2026 the supported versions are `2026-01`, `2026-04`, `2026-07`, and `2026-10`. Shopify falls forward a retired version to the oldest supported stable version without failing. That means:

- Today the request is actually served as `2026-01`.
- On **16 January 2027**, `2026-01` retires and the app will silently move to `2026-04`.
- Response shapes can change, so checkout/catalog code may break without a deploy.

**Fix:** pin `2026-10` (latest stable at audit time), run the catalog and product-detail queries, and log the `X-Shopify-API-Version` response header so a future fall-forward is visible.

---

### A3. Client-side OpenAI key handling — **High**

**Where:** `src/services/aiClient.ts:40-47`, `src/components/ai/TrevoriAIChat.tsx:60,142-144,204`

The browser reads `trevori_openai_api_key` from `localStorage` and can call OpenAI directly. `VITE_OPENAI_API_KEY` would also be bundled into client code. This exposes a billable secret to anyone who opens DevTools or the bundle.

**Fix:** remove the client-side key input and the `VITE_OPENAI_API_KEY` path. Keep `OPENAI_API_KEY` server-only. If the AI feature must work in production, add it to the shared router with auth/rate limits.

---

### A4. Inconsistent production API surface — **High**

**Where:** `server/vitePluginApi.ts` vs `server/apiRouter.mjs`

`/api/ai/chat`, `/api/ai/vision`, and `/api/cart/verify` exist only in the Vite middleware/standalone server. The Vercel production entry (`api/index.mjs`) only calls `apiRouter.mjs`, so these routes return 404 in production.

The AI client hides the failure by falling back to local logic. `/api/cart/verify` therefore cannot protect production checkout.

**Fix:** move the routes into the shared router (or a shared service layer) so dev, standalone, and Vercel behave identically; add a contract test.

---

### A5. Price tampering at order creation — **High**

**Where:** `server/apiRouter.mjs:736, 764`

```ts
const unitPriceINR = Math.round(Number(item?.unitPriceINR));
// ...
const subtotalINR = items.reduce((sum, item) => sum + item.unitPriceINR * item.quantity, 0);
```

The server recomputes coupons, shipping, and discounts, but it still accepts the browser's unit price. A modified client can submit a lower price and the server will charge it.

**Fix:** resolve each `productId` against Shopify/Printrove on the server (or a server-side catalog snapshot) and use that price. Reject unknown products and unavailable variants.

---

### A6. No shipping address at checkout — **High (business, not just security)**

**Where:** `src/pages/CartPage.tsx`, `src/pages/CartDrawer.tsx`, `src/pages/ProductDetailPage.tsx`

The order API accepts `shippingAddress`, but the current checkout does not collect one. Orders can be paid without a delivery address, blocking fulfillment.

**Fix:** add an address form, persist addresses, and require a complete address before creating the Razorpay order.

---

### A7. No Razorpay webhook and no idempotency — **High**

**Where:** `server/apiRouter.mjs:759-881`

Payment status is only updated when the browser calls `/api/razorpay/verify`. If the customer closes the tab after paying, the order can remain `pending` even though Razorpay captured the money. There is also no idempotency key, so retries can create duplicate orders.

**Fix:** add a signature-verified Razorpay webhook and an idempotency key per checkout attempt.

---

### A8. Google OAuth uses the implicit token flow — **Medium**

**Where:** `src/pages/LoginPage.tsx:38,129-131`, `src/App.tsx:63-93`

The client ID is hardcoded, and the app uses `response_type=token`, which returns the access token in the URL fragment. Implicit flow is not the recommended pattern for new apps.

**Fix:** move the client ID to configuration, use the authorization-code flow with PKCE on web, and `expo-auth-session` with PKCE on mobile. Keep the existing Google login working during migration.

---

### A9. Printrove credentials were historically committed — **High**

**Where:** README warning (`README.md:145`)

A previous revision committed a live Printrove JWT. Removing it from the current file does not remove it from git history. The only reliable remediation is to **rotate** the Printrove API token and refresh token.

**Fix:** rotate both tokens in the Printrove dashboard, update deployment secrets, and optionally scan history with a tool such as `gitleaks`.

---

### A10. Database TLS accepts any certificate — **Medium**

**Where:** `server/db.mjs:49`

```ts
ssl: isLocal ? false : { rejectUnauthorized: false },
```

This disables certificate validation for hosted Postgres. It works, but it weakens transport security.

**Fix:** use `ssl: true` (or provide the provider CA) once the connection string is confirmed; keep `rejectUnauthorized: false` only as a documented fallback.

---

### A11. No CORS policy for mobile — **Medium**

The current API is same-origin only. Mobile apps have no browser origin, and a separate API host will need an explicit allowlist. Without one, either mobile is blocked or the API becomes permissive by accident.

**Fix:** add an explicit CORS allowlist for the production website, preview URLs, and mobile; allow `Authorization` for bearer tokens and `Content-Type`; handle `OPTIONS`.

---

### A12. No Content-Security-Policy — **Medium**

`vercel.json` sets `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, and a camera permission policy, but there is no CSP. The app loads Google Fonts, Google Identity Services, Razorpay Checkout, and possibly remote images, so a CSP needs to be designed rather than copied.

**Fix:** add a CSP in Next.js `headers()` with explicit script/style/img/frame/connect sources; test Razorpay and Google login before enforcing.

---

### A13. Broken automated tests — **Medium**

**Where:** `server/testSuite.mjs`

The suite imports `.js` files that do not exist (the sources are `.ts`), and there is no `test` script. There are no regression tests for auth, pricing, Razorpay signatures, or order creation.

**Fix:** add a real test runner (Vitest or `node:test`), test the pure pricing/auth/razorpay helpers, and add an API smoke test.

---

### A14. Fake customer order/address data — **Medium**

**Where:** `src/pages/DashboardPage.tsx:172` and surrounding tabs

`const orders: Order[] = []` and hardcoded returns/addresses mean customers cannot see real orders. This is a correctness/privacy issue as much as a feature gap: it looks like data but is not.

**Fix:** call `GET /api/orders` (and a new order-detail endpoint), remove hardcoded placeholders, and show an honest empty state.

---

### A15. Licensing and ownership ambiguity — **High (legal/business)**

There is no `LICENSE` file. The project directory is `trenzio-storefront`, the brand is `TREVORI`, and the first commit was "Trenzio", which suggests a rebrand or template origin. Before reselling, migrating, or publishing a mobile app, confirm ownership of:

- the source code and any template licence,
- the brand name, logo, fonts, and photography,
- the Shopify store,
- the Printrove merchant account,
- the Razorpay account,
- the Google OAuth client.

This is not a code fix; it needs a human decision.

---

## B. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| 1 | Checkout breaks during migration | Medium | High | Keep Vite live; test Razorpay with test keys; add webhook + idempotency before cutover |
| 2 | Price tampering | High | High | Server-side price resolution from catalog; reject unknown products |
| 3 | Shopify API fall-forward changes behaviour | High | High | Pin `2026-10`; log `X-Shopify-API-Version`; re-test after each quarterly release |
| 4 | Printrove sync times out on serverless | High | Medium | Move full sync to a background job/worker; cache results in Postgres |
| 5 | AI vision payload exceeds serverless body limit | High | Medium | Downscale images client-side or upload to storage; process asynchronously |
| 6 | Mobile cookie auth does not work | High | High | Add bearer + refresh tokens; keep web cookies unchanged |
| 7 | No shipping address blocks fulfillment | High | High | Add addresses table + form before enabling mobile checkout |
| 8 | Payment captured but order stays pending | Medium | High | Add Razorpay webhook; reconcile pending orders |
| 9 | Duplicate orders on retry | Medium | Medium | Idempotency key per checkout |
| 10 | Secrets leak via source or history | Medium | High | Rotate tokens; remove fallbacks; run `gitleaks`; never use `VITE_` for secrets |
| 11 | React 19 + R3F v8 incompatibility | Medium | Medium | Upgrade `@react-three/fiber`/`drei` or pin a React 18-compatible Next setup; test 3D |
| 12 | Next.js Route Handler timeout for Printrove/AI | Medium | Medium | Run slow jobs outside the request path; use Node runtime and adequate limits |
| 13 | SEO redirects lose rankings | Medium | Medium | Maintain a redirect map; keep old URLs; submit sitemap; monitor Search Console |
| 14 | App-store rejection | Medium | Medium | Privacy policy, account deletion, physical-goods payment compliance |
| 15 | Duplicate web/mobile business logic | Medium | Medium | Shared packages for types, pricing, coupons, validation |
| 16 | Admin breaks during migration | Low | High | Keep legacy admin on Vite; port later; test with real orders |
| 17 | Node 26 vs LTS drift | Medium | Low | Pin Node 22 LTS in `.nvmrc`/`engines`; use the same version in CI |
| 18 | Licensing/ownership dispute | Low | High | Verify code/template/brand/account ownership before launch |
| 19 | Database TLS weakened | Medium | Medium | Use proper CA validation when provider allows |
| 20 | Uncommitted work lost during migration | Low | High | Baseline is committed; tag `v1-baseline`; work in small branches |

---

## C. Secret rotation checklist (user action)

These must be done in the provider dashboards, not in code:

- [ ] Rotate **Printrove API token** and **refresh token**.
- [ ] Rotate **Shopify Storefront API token**.
- [ ] Rotate **Razorpay key pair** if there is any chance it was exposed; keep `RAZORPAY_KEY_SECRET` server-only.
- [ ] Set/rotate **`RAZORPAY_WEBHOOK_SECRET`** when the webhook is added.
- [ ] Rotate **`ADMIN_PASSWORD`** to a long unique value.
- [ ] Rotate **`CRON_SECRET`**.
- [ ] Review the **Google OAuth client**; keep the client ID public but move it to configuration.
- [ ] Confirm **`DATABASE_URL`** is the pooled production connection and is not committed.
- [ ] Confirm **`OPENAI_API_KEY`** is server-only and has a spending limit.
- [ ] Scan git history for secrets (e.g. `gitleaks detect --source .`).

Until these are rotated, treat the current credentials as potentially compromised.
