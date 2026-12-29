# Game detail & leaderboard

Public read endpoints (no `Authorization` header), same as `GET /v1/bootstrap`.

## Resolve `gameId`

Path param matches `POST /v1/sets` body `game_id`: Postgres `games.id` (UUID text), `slug`, or `client_game_id` (seed: `game-team-wed`).

Unknown or **unpublished** games → `404` `{ "code": "not_found", "message": "Game not found" }`.

## `GET /v1/games/:gameId`

Returns catalog fields the client needs to render a game screen:

- `id`, `slug`, `client_game_id`, `title`, `description`
- `routine_id` and nested `routine` `{ id, slug, title }` when linked
- `badges[]` from `game_badges`

## `GET /v1/games/:gameId/leaderboard`

### Ranking (documented contract)

- **Metric:** each player’s **best** `total_reps` (`set_records.rep_count`) among sets for this game where `published_to_leaderboard = true`.
- **Excluded:** `held_for_parent` and `rejected` uploads keep `published_to_leaderboard = false` and never affect rank or appear as rows.
- **Tiebreak** (stable): higher `best_total_reps` first; then earlier `uploaded_at` of the set that achieved that best; then `player_profile_id` ascending.

### Pagination

| Query | Default | Max | Validation |
|-------|---------|-----|------------|
| `limit` | 25 | 100 | integer ≥ 1 and ≤ 100 |
| `offset` | 0 | — | non-negative integer |

Bad params → `400` `validation_error`.

Ordering is stable for a fixed dataset: sort key is `(rank)` as defined above.

### Display names

Response entries include only:

- `rank` (1-based)
- `leaderboard_display_name` (game-specific alias)
- `best_total_reps`

Never `player_profile_id`, claim `display_name`, or household fields.

**Alias source:** `player_game_leaderboard_names` for `(player_profile_id, game_id)`.

**Fallback** when no row exists: `WallStar_<first 8 hex chars of player UUID>` (no dashes). Clients may later set aliases via a future write API; until then the fallback is deterministic and COPPA-safe.

## Migration

`1735066200000_player-game-leaderboard-names.cjs` adds `player_game_leaderboard_names`.