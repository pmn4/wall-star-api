# Squads / communities

Public reads; join and leave use device token auth (same as `POST /v1/sets`).

## `is_member` (device token only)

When `GET /v1/communities` or `GET /v1/communities/:communityId` includes a valid `Authorization: Bearer wst_…` header, each community object includes `is_member` (boolean): `true` when that player has an active membership (`left_at IS NULL`), else `false`. With no bearer header, the field is omitted (not `false`). Invalid or revoked tokens on these public reads still return `401` as today.

`GET /v1/communities?mine=true` (requires `wst_`) returns every community kind the player is actively in (`standard`, `challenge`, `team`, …), plus pending/denied group approval `requests` unchanged.

## Resolve `communityId`

Path param: Postgres `communities.id` (UUID text) or `slug` (seed: `wolves`).

Unknown community → `404` `{ "code": "not_found", "message": "Community not found" }`.

## Visibility (counts, leaders, member names)

Same bar as `GET /v1/games/:gameId/leaderboard`:

1. Active membership (`community_memberships.left_at IS NULL`).
2. At least one **published** set on a game linked to the squad (`community_games`).
3. `parent_settings.leaderboard_opt_in = true`.
4. `player_game_privacy.show_on_leaderboard = true` (missing row → false).

Held or rejected uploads never count. Opted-out players are excluded from `visible_member_count`, `current_leader`, and `members[]`.

Display names are **alias-only** via `src/games/leaderboardAlias.ts` on the squad’s primary linked game (lowest `game_id`).

## Leave

`POST /v1/communities/:communityId/leave` sets `left_at` on the membership row only (soft leave). Re-join clears `left_at`.

Idempotent leave when not an active member → `200` with `"status": "not_a_member"` (not `404`).

## Migrations

`1735067000000_community-membership-left-at.cjs` — adds nullable `left_at` and partial index for active memberships.

**Rollback warning:** running `down` on that migration drops `left_at`, so players who left appear active again. Restore from backup if production rollback is required.

## Response ordering (no pagination)

- `GET /v1/communities`: `communities` sorted by `name` ascending.
- `GET /v1/communities/:communityId`: `members[]` sorted by `leaderboard_display_name` ascending; `current_leader` is best reps on squad-linked games, then earlier upload, then player id (same tie-break as leaderboards). No `limit`/`offset`; extra query params are ignored.

## Errors

JSON `{ "code": "<stable_code>", "message": "..." }` — `unauthorized` (401), `not_found` (404), `rate_limited` (429), `internal_error` (503). Malformed JSON on a mutating route may surface as `internal_error` (500) from the framework.

## Join / leave bodies

No request body; extra JSON fields are ignored. Path accepts UUID or slug.
