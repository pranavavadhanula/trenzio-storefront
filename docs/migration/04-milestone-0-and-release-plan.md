# 04 — Milestone 0 Checklist and Release Plan

This is the beginner-friendly plan. Each milestone has a clear goal, a small task list, and a "done when" test.

---

## Part 1 — Milestone 0: protect the current business

**Goal:** make the existing site safe to build on before adding anything new.

### 1.1 Completed in this audit

- [x] Inspected the full repository.
- [x] Confirmed the working tree is clean and the baseline is committed (`52369bd`).
- [x] Confirmed `npx tsc --noEmit` passes.
- [x] Confirmed a production build exists in `dist/` (8 Dec 2026, 13:18).
- [x] Documented the current architecture, security findings, risks, target architecture, and migration plan.
- [x] Verified the Shopify API support window: `2024-07` is retired; `2026-10` is the latest stable as of December 2026.

### 1.2 Safe code fixes (need your approval before I touch code)

These are additive or fail-closed changes. None removes a working feature.

- [ ] **Tag the baseline:** `git tag v1-baseline` so there is a known-good rollback point.
- [ ] **Remove the hardcoded Shopify token fallback** in `src/services/shopify.ts`; require environment variables and show a clear configuration message.
- [ ] **Upgrade the Shopify API version** from `2024-07` to `2026-10`; log `X-Shopify-API-Version` and re-test product fetch.
- [ ] **Move the Google client ID** out of `src/pages/LoginPage.tsx` into configuration; keep the current login working. The code+PKCE upgrade can follow.
- [ ] **Remove the client-side OpenAI key path** (`trevori_openai_api_key`, `VITE_OPENAI_API_KEY`); keep `OPENAI_API_KEY` server-only.
- [ ] **Fix production API parity:** add `/api/ai/chat`, `/api/ai/vision`, and `/api/cart/verify` to the shared router, or explicitly return a clear "not available" response and remove the silent fallback.
- [ ] **Fix the test harness:** add a real `test` script and tests for pricing, coupon rules, Razorpay signature verification, and order validation.
- [ ] **Pin Node LTS:** add `.nvmrc`/`engines` for Node 22 and use the same version in CI.
- [ ] **Add a secrets scan** (e.g. `gitleaks`) to CI or run it locally once.

### 1.3 Actions only you can do (provider dashboards)

- [ ] Rotate the **Printrove API token** and **refresh token**.
- [ ] Rotate the **Shopify Storefront token**.
- [ ] Confirm/rotate **Razorpay** keys if there is any exposure risk.
- [ ] Rotate **`ADMIN_PASSWORD`** and **`CRON_SECRET`**.
- [ ] Confirm **`DATABASE_URL`**, **`OPENAI_API_KEY`**, and all email secrets are set in Vercel and are server-only.
- [ ] Verify a database backup restore, not just that a backup exists.
- [ ] Confirm **Printrove can create fulfillment orders**; if not, keep manual admin fulfillment.
- [ ] Confirm **ownership/licensing** of the code, brand, Shopify store, Printrove merchant, Razorpay account, and Google OAuth client.

### 1.4 Do not do yet

- Do not create `next-web/` or `mobile/` until Gate C.
- Do not move or delete the Vite app.
- Do not change the database schema destructively.
- Do not switch production auth or payments.

### 1.5 Milestone 0 "done when"

- The Vite app still builds and runs.
- No secret is hardcoded in source.
- The Shopify catalog loads on a supported API version.
- Pricing/auth/Razorpay tests pass.
- The backup restore path has been verified.
- You have approved Gate B.

---

## Part 2 — The smaller first release

The full web + mobile + admin port is too large for one release. The first release should be **the website only**, because the website is the existing revenue channel and the shared API must be proven before mobile depends on it.

### Release 1 scope (website)

**Include:**

1. Next.js App Router + TypeScript foundation.
2. Tailwind palette, fonts, navbar, footer, layout.
3. Home page with the existing 3D wardrobe (client-only, lazy-loaded, grid fallback).
4. Collections and product pages from the shared API.
5. Product detail with size/colour selection.
6. Cart and wishlist (local storage, same line-item format).
7. Login, signup, Google login, password reset.
8. Checkout with a real shipping address.
9. Razorpay create-order + verify + webhook + idempotency.
10. Order confirmation and real order history in the account dashboard.
11. SEO: metadata, canonical URLs, JSON-LD, sitemap, robots.
12. Redirects from old URLs.

**Keep on the legacy Vite app:**

- `/admin` and admin APIs.
- The old storefront as a rollback site.

**Defer to Release 2+:**

- Expo mobile app.
- Virtual try-on / MediaPipe.
- AI stylist production hardening.
- Server-side cart sync.
- Printrove automatic fulfillment.
- Admin port to Next.js.
- Retiring the Vite app.

### Release 1 acceptance test

A real customer can:

1. Open the Next.js site.
2. Browse collections and a product.
3. Add to cart.
4. Sign in.
5. Enter a shipping address.
6. Pay with Razorpay test keys.
7. Land on the confirmation page.
8. See the order in the account dashboard.
9. See the same order in the legacy admin.
10. Receive correct SEO metadata on a shared product URL.

---

## Part 3 — Beginner-friendly milestones

### Milestone 1 — Shared API foundation (about 1–1.5 weeks)

**Goal:** one backend both clients can use.

- Keep `server/` as the logic layer; add thin Next.js route handlers.
- Add `packages/shared` and `packages/api-client`.
- Add catalog/product/collection endpoints with caching.
- Add `/api/v1` aliases; keep old endpoints working.
- Add mobile login/refresh/logout with bearer tokens.
- Add addresses table + CRUD.
- Add real order history + order detail.
- Add CORS allowlist and consistent errors.
- Add `checkout/quote` with server-side price validation.
- Keep the Vite app working against the same API.

**Done when:** curl/Postman can browse products, register, log in, add an address, and list orders; Expo can fetch products and log in.

---

### Milestone 2 — Next.js foundation and SEO pages (about 1.5–2 weeks)

**Goal:** a working, indexable storefront.

- Scaffold `next-web/` with App Router + TypeScript.
- Port Tailwind, fonts, layout, navbar, footer.
- Port home, about, contact, policies, lookbook.
- Build collections and product pages from the shared API.
- Add metadata, JSON-LD, sitemap, robots, canonical URLs.
- Add `next/image`; configure remote image domains.
- Integrate the 3D wardrobe with `next/dynamic({ ssr: false })`.
- Deploy a preview URL.

**Done when:** customers can browse the catalog and product pages; SEO metadata is correct; the wardrobe works with a fallback.

---

### Milestone 3 — Next.js commerce parity (about 1.5 weeks)

**Goal:** full purchase flow on Next.js.

- Port login, signup, Google, password reset.
- Port cart and wishlist.
- Add checkout with shipping address.
- Connect Razorpay create-order/verify/webhook.
- Port order confirmation and the account dashboard with real orders.
- Add redirects for old URLs.
- Keep `/admin` on the legacy app.

**Done when:** the Release 1 acceptance test passes end-to-end.

---

### Milestone 4 — Website cutover (3–5 days, then monitoring)

**Goal:** make Next.js production without losing the old site.

- Deploy Next.js to production.
- Keep the Vite app on a legacy hostname for rollback.
- Verify redirects, analytics, error monitoring.
- Test auth and checkout with test keys first.
- Switch DNS only after sign-off.

**Done when:** one week of stable production with no critical errors and a working rollback.

---

### Milestone 5 — Expo mobile MVP (about 2–3 weeks)

**Goal:** a usable iOS/Android shopping app.

- Scaffold `mobile/` with Expo Router.
- Add logo, splash, icons, theme.
- Auth with SecureStore + bearer/refresh tokens.
- Catalog, product detail, search/filter.
- Cart with AsyncStorage.
- Checkout with address + `react-native-razorpay`.
- Order confirmation and order history.
- Account/profile.
- EAS builds for TestFlight and Play internal testing.

**Done when:** internal testers can log in, buy a product, and see the order in the web admin.

---

### Milestone 6 — Mobile polish and launch (about 1–2 weeks)

- Push notifications for order updates.
- Deep links / universal links.
- Wishlist and address sync (optional).
- Privacy policy, account deletion, store metadata.
- Performance and accessibility fixes.

**Done when:** the app is submitted to the App Store and Play Store.

---

### Milestone 7 — Retire the Vite app (after 2–4 stable weeks)

- Port the admin to Next.js (or keep it as a separate small app).
- Archive the Vite code under `legacy/`.
- Remove the old deployment.
- Update docs and runbooks.

**Done when:** no rollback is needed and the team is comfortable with the new stack.

---

## Part 4 — Approval gates

| Gate | What you approve | What I do |
|---|---|---|
| **A** | This audit and plan | Wait |
| **B** | Safe Milestone 0 code fixes | Tag baseline, remove token fallback, upgrade Shopify version, fix AI parity, add tests, pin Node |
| **C** | Scaffold `next-web/` + shared API | Create folders, add packages, implement `/api/v1` read/auth paths |
| **D** | Production cutover | Deploy Next.js, keep Vite rollback, switch DNS |

No code beyond documentation has been changed. Reply with **Gate B approved** to start the safe Milestone 0 fixes, or tell me which items to adjust.
