# Index migrations (operations notes)

## New migration timestamps

Number new files at **`1735067400000` or higher** so they sort after every migration on `main` and after reserved bands used by sibling PRs. The constant `NEXT_MIGRATION_TIMESTAMP_FLOOR` in `tests/migrationTestDb.ts` matches this floor; `tests/idempotency-migration-upgrade.test.ts` applies `origin/main` migrations first, then branch-only files.

## `1735066500000_set-records-stats-indexes.cjs` (PR #8)

This migration adds `set_records_game_session_id_idx` and `game_sessions_player_profile_game_id_idx` using ordinary `CREATE INDEX` (not `CREATE INDEX CONCURRENTLY`). That is acceptable on empty or small databases during initial deploy, but it takes an exclusive lock on the table while the index builds.

**Follow-up for production scale:** future index migrations on large `set_records` / `game_sessions` tables should use `CREATE INDEX CONCURRENTLY` (via `pgm.sql` with `CONCURRENTLY` and without wrapping in a transaction, per node-pg-migrate constraints) so reads and writes are not blocked for the duration of the build.