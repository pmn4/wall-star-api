# Bootstrap catalog (`GET /v1/bootstrap`)

No auth. Serves the iOS home catalog from Postgres seed + public lobby stats.

Lobby stats use `src/bootstrap/gameLobbyStats.ts`, which delegates to `src/games/leaderboardQuery.ts` (`countLeaderboardParticipants`, `rankPublishedLeaderboard`).

## Game stats (additive)

Each `catalog.games[]` row keeps legacy fields and adds:

| Field | Source |
|-------|--------|
| `client_game_id` | `games.client_game_id`, else `games.slug` |
| `participant_count` | Eligible players with a published best set (see below) |
| `current_leader` | Top eligible player by best `rep_count`; `null` when count is 0 |
| `routine` | Embedded published routine + `phases` |

### Eligibility (leaderboard parity)

Counts and leader include a player only when **all** hold:

1. ≥1 `set_records` row for the game with `published_to_leaderboard = true`
2. `parent_settings.leaderboard_opt_in = true` for their household
3. `player_game_privacy.show_on_leaderboard = true`
4. Leader `leaderboard_display_name` is a **server-generated allowlist alias** only (see `games-leaderboard.md`). Stored names that do not match the generator pattern are regenerated on read. If alias resolution fails for a game, `current_leader` is `null` but `participant_count` is still returned.

### Performance & rate limits

- Lobby stats for all games are loaded with **batched SQL** (constant query count vs. game count) via `loadLobbyStatsByGameId`.
- An in-process cache TTL defaults to **5 seconds** (`BOOTSTRAP_LOBBY_CACHE_MS`; set `0` to disable, e.g. in tests).
- Anonymous `GET /v1/bootstrap`, `GET /v1/games/:gameId`, and `GET /v1/games/:gameId/leaderboard` share a per-IP rate limit (default **120 / minute**, env `PUBLIC_READ_RATE_LIMIT_MAX`). Excess → **429** `{ "code": "rate_limited", ... }`.

Held / rejected / unpublished sets never qualify.

**Ranking:** best `rep_count` per player; tiebreak `uploaded_at` ASC, then `set_records.id` ASC; leader tiebreak then `player_profile_id` ASC (same as paginated leaderboard).

## Migration

None in the bootstrap PR — `player_game_leaderboard_names` ships on `main`.