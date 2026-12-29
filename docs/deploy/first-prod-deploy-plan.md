# First production deploy plan

Operational checklist for the first Wall Star API production release. This is not automated; each step is manual and gated on explicit approval.

## Pre-deploy

1. Run database migrations via the normal release path (`npm run migrate` on the release phase).
2. Confirm application health checks and smoke tests against staging (if available).

## One-time data cleanup: legacy `duration_seconds = 60` defaults

Before PR #11, when clients omitted `duration_seconds` on `POST /v1/sets`, rows were stored with `duration_seconds = 60` and `metadata.duration_client_provided = false`. Current behavior stores `NULL` for omissions. Production may still hold legacy rows that should be cleaned to match semantics.

**Run this step only as part of the first production deploy.**

Do **not** run `--apply` or `--revert` on production unless **both** of the following give explicit go-ahead:

- Star Lord
- Patrick Newell

Script: `scripts/data/2026-12-duration-null-cleanup.ts` (not a migration; never auto-run).

1. **Backup** — Take a full database backup (provider snapshot or `pg_dump`) before any data change.
2. **Dry run** — `npx tsx scripts/data/2026-12-duration-null-cleanup.ts`  
   Prints counts only (`rows_to_clean`, `rows_duration_60_flag_missing`). No row ids or `DATABASE_URL` in output. Verify counts match expectations.
3. **Apply** — `npx tsx scripts/data/2026-12-duration-null-cleanup.ts --apply`  
   In one transaction: locks matching rows, backs up those ids to `set_records_duration_cleanup_backup`, then sets `duration_seconds = NULL` only on backed-up rows where `duration_seconds = 60` and `metadata.duration_client_provided` is explicitly `false`. Rows with a missing flag are left unchanged.
4. **Verify** — Re-run the dry-run command; `rows_to_clean` should be `0`. Spot-check application metrics and set upload flows.
5. **Revert if needed** — `npx tsx scripts/data/2026-12-duration-null-cleanup.ts --revert`  
   Restores `duration_seconds` from backup **only where the row is still NULL**, then deletes **all** rows from the backup table in the same transaction (idempotent). Use only if the apply step must be undone.

Requires `DATABASE_URL` in the environment. Do not commit or log connection strings.

If apply or revert fails with SQLSTATE `40P01` (deadlock), retry the same command after a short pause; row locks are taken in `id` order to reduce contention.

## Post-deploy

1. Monitor error rates and Postgres slow queries.
2. Record deploy SHA and migration version in the team runbook.