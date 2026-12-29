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
4. Leader `leaderboard_display_name` comes from `player_game_leaderboard_names` when present; otherwise `ensureLeaderboardAlias` on read (same as the paginated leaderboard route — never claim `display_name`). If alias resolution fails for a game, `current_leader` is `null` but `participant_count` is still returned.

Held / rejected / unpublished sets never qualify.

**Ranking:** best `rep_count` per player; tiebreak `uploaded_at` ASC, then `set_records.id` ASC; leader tiebreak then `player_profile_id` ASC (same as paginated leaderboard).

## Migration

None in the bootstrap PR — `player_game_leaderboard_names` ships on `main`.