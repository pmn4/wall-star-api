# Index migrations (operations notes)

## `1735066500000_set-records-stats-indexes.cjs` (PR #8)

This migration adds `set_records_game_session_id_idx` and `game_sessions_player_profile_game_id_idx` using ordinary `CREATE INDEX` (not `CREATE INDEX CONCURRENTLY`). That is acceptable on empty or small databases during initial deploy, but it takes an exclusive lock on the table while the index builds.

**Follow-up for production scale:** future index migrations on large `set_records` / `game_sessions` tables should use `CREATE INDEX CONCURRENTLY` (via `pgm.sql` with `CONCURRENTLY` and without wrapping in a transaction, per node-pg-migrate constraints) so reads and writes are not blocked for the duration of the build.