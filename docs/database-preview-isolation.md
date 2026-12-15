# Preview database isolation

## Vercel variables

- **Preview:** `PREVIEW_DATABASE_URL` is required and must point to a separately provisioned Preview database using a Preview-only role.
- **Production:** `DATABASE_URL` is required and must remain scoped to Production.
- Do not add database URLs as Shared variables. Preview rejects `DATABASE_URL`, `POSTGRES_URL`, and `POSTGRES_PRISMA_URL`; Production rejects `PREVIEW_DATABASE_URL`. Production also rejects PostgreSQL aliases that differ from `DATABASE_URL`.
- Local development and tests may continue to use `DATABASE_URL`, `POSTGRES_URL`, or `POSTGRES_PRISMA_URL` when `VERCEL_ENV` is not `preview` or `production`.

The application selects the URL from the environment name and verifies the database and role actually assigned by PostgreSQL when each new pool connection is established. It does not treat a URL containing `preview` as proof of isolation. The verification reports only `current_database()` and `current_user`; connection strings and driver error text are never included in those results.

## Administrator identity check

Before enabling Preview writes, provision a distinct database and role. In the database provider's SQL editor, run this read-only query separately against the Preview and Production connections:

```sql
SELECT current_database() AS database_name, current_user AS database_role;
```

Record only those two fields in the approved operations record. Also verify in Neon that Preview and Production use different project IDs and compute endpoint IDs, and confirm that the Vercel Preview URL is sourced from the Preview project's endpoint. Matching default database names or role names do not by themselves indicate shared infrastructure. Never paste or log either connection string. Verify the Preview role has only the privileges needed for the current application schema behavior; `ensureSchema()` creates/updates tables and indexes at runtime, so the Preview role needs the appropriate DDL privileges on the Preview database only.

After the identity comparison, add `PREVIEW_DATABASE_URL` in the Vercel project's **Preview** scope, keep `DATABASE_URL` in **Production** scope, and redeploy Preview so the new configuration is applied. A missing or conflicting URL fails closed. Do not consider Preview isolated until the provider-side identity comparison is complete.

## Schema initialization

This release uses the existing lazy `ensureSchema()` implementation, not a versioned migration runner. The schema behavior was not changed by the isolation fix. When a configured API request first reaches a server instance, the existing schema DDL runs in a transaction against the selected, identity-verified database.
