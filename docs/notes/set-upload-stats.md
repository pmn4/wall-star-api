# Set upload stats (`POST /v1/sets`)

Additive response fields so the iOS client does not derive personal bests, streaks, or publish state from the current session alone.

## `publish_status` vs `status`

Both fields are set from the same value: `resolveSetUploadStatus(player_profile_id, published_to_leaderboard)` in `src/setStatus.ts`. **`publish_status` is the canonical name** for leaderboard/feed visibility; `status` is kept for existing clients. They are always equal on this endpoint.

## `personal_best`

Per **player** and **game** of the uploaded set (`game_sessions.game_id`).

| Field | Meaning |
|-------|---------|
| `total_reps` | Maximum `rep_count` among **all** of the player’s sets for that game. |
| `is_new_pb` | `true` when this request’s set `rep_count` is **strictly greater** than every **other** set by that player for that game (ties are not a new PB). |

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