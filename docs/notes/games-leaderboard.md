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

### Auth & visibility

Public. A player appears only when **all** hold:

1. At least one set for this game with `published_to_leaderboard = true` (held/rejected uploads excluded).
2. `parent_settings.leaderboard_opt_in = true` for the player’s household (default **false**).
3. `player_game_privacy.show_on_leaderboard = true` (default **false**; missing row treated as false). Parents set this for all household players via `PATCH /v1/parent/settings` (`docs/notes/parent-settings.md`); claim does not create rows.

### Ranking

- **Metric:** each eligible player’s **best** `rep_count` among published sets for this game.
- **Tiebreak:** earlier `uploaded_at` of the achieving set, then `player_profile_id` ascending.
- **`rank`:** JSON **number**, 1-based, sorted numerically in responses.

### Pagination

| Query | Default | Max | Validation |
|-------|---------|-----|------------|
| `limit` | 25 | 100 | integer 1–100 |
| `offset` | 0 | 10_000 | non-negative integer ≤ 10_000 |

Bad params → `400` `validation_error` (including oversized `offset`; never `503` from bigint overflow).

**Known gap:** offset pagination can shift if new published sets land between requests (duplicates/gaps across pages). Keyset cursors may follow later.

### Display names

Entries expose only `rank`, `leaderboard_display_name`, and `best_total_reps`.

Aliases live in `player_game_leaderboard_names` per `(player_profile_id, game_id)`. The server **generates** missing aliases on first set upload or leaderboard read using an internal allowlisted word + numeric suffix (pattern `^[A-Z][a-z]+[0-9]{2,4}$`). Never derived from `player_profile_id` or claim `display_name`.

**Serving (read paths never write):** Responses use `player_game_leaderboard_names` only when `source = 'generated'` **and** `display_name` passes allowlist validation (word in `LEADERBOARD_ALIAS_WORDS`, suffix 10–9999). Otherwise the API serves a **stable ephemeral** allowlist-shaped alias derived in memory (`deriveEphemeralLeaderboardAlias`) — legacy/free-text rows (default `source = 'legacy'`) are left **byte-for-byte unchanged**. `POST /v1/sets` may insert a new `generated` row when none exists; it does **not** overwrite legacy rows.

**Migration:** `1735066600000_player-game-leaderboard-name-source.cjs` adds `source` (`generated` | `legacy`, default `legacy`). `1735066700000_leaderboard-alias-backfill-source.cjs` sets `source = generated` only for rows matching the **1735066300000** backfill shape (allowlisted word, suffix 100–9999) with a published leaderboard set — regex-shaped **manual** legacy rows whose word is **not** on the allowlist (e.g. `Emma2014`) stay `legacy`. Rows that look like server aliases but were inserted manually as `legacy` with an allowlisted word cannot be distinguished from the backfill and are also marked `generated` (they would be served the same as if stored generated).

**Ephemeral collisions:** `deriveEphemeralLeaderboardAlias` is deterministic per `(player, game)`; `resolveUniqueLeaderboardDisplayNames` bumps a disambiguator so fallback names do not repeat within a single leaderboard response.

**Future write routes:** aliases must remain server-generated, allowlist-validated, or parent-approved — not arbitrary free text from children.

## Shared ranking module

`src/games/leaderboardQuery.ts` exports `rankPublishedLeaderboard` and `countLeaderboardParticipants` for bootstrap “current leader” work in parallel PRs.

**Isolation:** `rankPublishedLeaderboard` runs its page read under `REPEATABLE READ`. Concurrent set uploads in other transactions can raise Postgres `40001` (serialization failure); the route retries the snapshot transaction up to **3** times before surfacing an error.

## Migrations

- `1735066200000_player-game-leaderboard-names.cjs` — alias table
- `1735066300000_leaderboard-alias-uniqueness-backfill.cjs` — unique `(game_id, display_name)`, backfill random aliases
- `1735066700000_leaderboard-alias-backfill-source.cjs` — set `source = generated` on provable backfill rows

## Other gaps

- `POST /v1/sets` still accepts unpublished `game_id` (pre-existing); those sets never surface on leaderboard.
