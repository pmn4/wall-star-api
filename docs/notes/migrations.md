# Database migrations

Migrations live in `migrations/` and are applied with `npm run migrate` (`node-pg-migrate up`).

## Timestamp ordering

Each migration file name starts with a numeric timestamp (milliseconds). **New migrations merged to `main` must use a timestamp greater than every migration already on `main` at merge time.**

If a PR adds a migration whose timestamp sorts before (or equal to) a migration already on the base branch, `npm run migrate` on an existing database (for example a Heroku release that already ran older migrations) will not apply the new file correctly, even though CI against a fresh database may pass.

CI on pull requests enforces this with `scripts/ci/check-migration-order.ts` and proves the upgrade path by migrating a database to the PR base, then running the PR’s migrations on the same database.