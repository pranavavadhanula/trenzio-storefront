# 05 — Phase 1 Implementation Record

**Status:** Phase 1 (security and configuration hardening) implemented. Phase 2 not started.
**Path:** A — stabilise the existing Vite storefront and shared API before the mobile app and optional Next.js migration.

---

## Phase 1 scope

1. Remove hardcoded Shopify domain/token fallbacks.
2. Keep Shopify credentials server-side only; the browser talks to `/api/shopify/*`.
3. Make missing Shopify configuration fail safely with a `503`.
4. Move Shopify cart creation behind the server.
5. Remove the `VITE_RAZORPAY_*` server fallback.
6. Move the Google OAuth client ID into public client configuration.
7. Upgrade the default Storefront API version to `2026-10`.
8. Broaden `.env` ignore rules.
9. Add a tracked-file secret scan and a CI workflow.
10. Pin Node to the current LTS line.

---

## Files changed

### New

| File | Purpose |
|---|---|
| `server/shopify.mjs` | Server-side Storefront client, configuration validation, checkout creation. |
| `src/config/env.ts` | Public build-time client configuration. |
| `scripts/scan-secrets.mjs` | Secret scan that prints file/line only, never values. |
| `.nvmrc` | Node 22 LTS. |
| `.github/workflows/ci.yml` | Typecheck, secret scan and build on push/PR. |
| `docs/migration/05-implementation-plan.md` | This record. |

### Edited

| File | Change |
|---|---|
| `server/apiRouter.mjs` | Shopify proxy is fail-closed; added `/api/shopify/checkout`; new error types. |
| `src/services/shopify.ts` | Removed hardcoded fallbacks and direct token calls; proxy-only. |
| `src/pages/LoginPage.tsx` | Google client ID comes from configuration with a clear missing-config message. |
| `server/razorpay.mjs` | Removed `VITE_RAZORPAY_*` fallback. |
| `vite.config.ts` | Exposes server-side Shopify variables to the dev API middleware. |
| `.env.example` | Documents server-side Shopify variables and the public Google client ID. |
| `.gitignore` | Ignores all `.env.*` files except `.env.example`. |
| `package.json` | Added `typecheck` and `check:secrets` scripts, Node engine. |
| `README.md` | Shopify setup now documents server-side variables. |

### Explicitly untouched

- `src/components/wardrobe/WardrobeExperience.tsx`
- `src/components/wardrobe/WardrobeScene.tsx`

---

## Required environment variables after Phase 1

Server-only:

```text
SHOPIFY_STORE_DOMAIN
SHOPIFY_STOREFRONT_TOKEN
SHOPIFY_API_VERSION
DATABASE_URL
ADMIN_EMAIL
ADMIN_PASSWORD
RAZORPAY_KEY_ID
RAZORPAY_KEY_SECRET
PRINTROVE_API_TOKEN
CRON_SECRET
```

Public:

```text
VITE_GOOGLE_CLIENT_ID
```

`VITE_SHOPIFY_STORE_DOMAIN` and `VITE_SHOPIFY_STOREFRONT_TOKEN` are no longer used.

---

## Verification

```bash
npm run typecheck
npm run build
npm run check:secrets
```

Manual checks:

- Missing Shopify env returns a safe `503` from `/api/shopify/graphql`.
- The built client bundle contains no Shopify token.
- The two wardrobe files are byte-for-byte unchanged.

---

## Next gate

Wait for approval before Phase 2 (website functionality, auth, checkout and orders).
