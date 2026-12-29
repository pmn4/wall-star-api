# Set upload stats (`POST /v1/sets`)

Additive response fields so the iOS client does not derive personal bests, streaks, or publish state from the current session alone.

## `publish_status` vs `status`

Both fields are set from the same value: `resolveSetUploadStatus(player_profile_id, published_to_leaderboard)` in `src/setStatus.ts`. **`publish_status` is the canonical name** for leaderboard/feed visibility; `status` is kept for existing clients. They are always equal on this endpoint.

## `personal_best`

Per **player** and **game** of the uploaded set (`game_sessions.game_id`).

| Field | Meaning |
|-------|---------|
| `total_reps` | Maximum `rep_count` among **all** of the player’s sets for that game. |
| `is_new_pb` | `true` when this set is the **first** for that player+game, or when `rep_count` is **strictly greater** than every **other** set (a tie at the existing max is not a new PB). A first set with `0` reps is still a PB (`is_new_pb: true`). |

**Held and rejected sets count** toward the player’s own PB — they are the player’s data even when `published_to_leaderboard = false`. They never affect public leaderboard PB (published-only), which is unchanged in `leaderboardQuery.ts`.

Idempotent replays recompute from persisted rows, so `is_new_pb` matches the first successful upload for that `client_set_id`.

## `streak`

Global activity streak for the token player (any game).

| Field | Meaning |
|-------|---------|
| `consecutive_days` | Length of the run of **UTC calendar days** with at least one uploaded set, counting backward from the player’s **most recent** set day (inclusive). |

**Day boundary:** UTC (`uploaded_at` cast to `date` in UTC). There is no per-player timezone column in schema today.

**What counts:** Every `set_records` row for the player, regardless of `published_to_leaderboard` or upload `status` / `publish_status`.

Example: sets on Mon, Tue, Wed → `3`. No set Thu; set Fri → `1`. Two sets same UTC day → that day counts once.

**Lookback cap:** The server scans at most the **400** most recent distinct UTC activity days when computing streak (see `STREAK_DISTINCT_DAY_LOOKBACK`). Longer unbroken streaks would be reported as `400`.

## Request validation (related)

| Field | Rule |
|-------|------|
| `duration_seconds` | Optional; when provided must be an integer **1–86_400** (seconds per day). Omission stores `NULL` (no server default) and does not count toward duration-based badges. |

**Admin (`/admin/api/sets`):** `durationSeconds` is `number | null` on set list/detail JSON when the row has no stored duration (omitted client upload or legacy ambiguous rows). The admin UI shows `—` for null.
| `total_reps` | Non-negative integer up to `2_147_483_647` (int4 column max). |

## Leaderboard alias on upload

`ensureLeaderboardAlias` runs after every **new** set save (posted, held, or rejected) so held players still get a server alias row; only **posted** sets appear on public leaderboards.

Indexes: migration `1735066500000_set-records-stats-indexes.cjs` (`set_records.game_session_id`, `game_sessions(player_profile_id, game_id)`).