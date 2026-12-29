# iOS client ↔ Wall Star API mapping

Server view of the same contracts documented in `wall-star-ios/docs/BACKEND_INTEGRATION.md`.

## Base URL

- Local Simulator default: `http://127.0.0.1:3000`
- iOS reads `WALL_STAR_API_BASE_URL` from Info.plist (XcodeGen / build setting).

## Errors

All non-2xx JSON bodies:

```json
{ "code": "<stable_code>", "message": "human text" }
```

| `code` | HTTP | iOS handling |
|--------|------|----------------|
| `not_found` | 404 | `InviteServiceError.serverError` |
| `invite_expired` | 410 | `InviteServiceError.expired` |
| `validation_error` | 400 | `InviteServiceError.serverError` |
| `internal_error` | 503 | `InviteServiceError.serverError` |
| `rate_limited` | 429 | Back off and retry (public reads + onboarding claim) |

Transport failures map to `InviteServiceError.offline`.

## `InviteServiceProtocol`

### `resolveInvite(code:)`

- **HTTP:** `GET /v1/invites/resolve/:code`
- **Response 200:**

```json
{
  "invite": {
    "id": "<uuid>",
    "code": "WOLVES26",
    "game_id": "game-team-wed",
    "game_title": "Beat the Clock (60s)",
    "inviter_name": "Maya R.",
    "community_name": "Wolves Squad",
    "status": "pending",
    "last_error_message": null,
    "created_label": "Today"
  }
}
```

JSON keys use **snake_case**; iOS decodes with `keyDecodingStrategy = .convertFromSnakeCase` into `InviteItem`.

### `retryInvite(_:)`

- **HTTP:** `POST /v1/invites/:id/retry` where `:id` is the invite UUID from resolve.
- **Response 200:** same `{ "invite": { ... } }` shape with `status: "pending"`.

## `LeaderboardSyncServiceProtocol`

### `submitSet(_:profile:)`

- **HTTP:** `POST /v1/sets` (fire-and-forget on device when profile is approved and `gameID` is set)
- **Headers:** `Idempotency-Key: <client_set_id>` (optional; body idempotency also supported)
- **Body (snake_case):**

| Field | Source (`SetRecord` / `PlayerProfile`) |
|-------|----------------------------------------|
| `client_set_id` | `SetRecord.id` (must be UUID) |
| `client_player_id` | `PlayerProfile.id` |
| `game_id` | `SetRecord.gameID` |
| `mode` | `SetRecord.mode.rawValue` |
| `total_reps` | `SetRecord.totalReps` |
| `right_reps` | `SetRecord.rightReps` |
| `left_reps` | `SetRecord.leftReps` |
| `fakes` | `SetRecord.fakes` |
| `catches` | `SetRecord.catches` |
| `drops` | `SetRecord.drops` |
| `duration_seconds` | `SetRecord.durationSeconds` |
| `routine_title` | `SetRecord.routineTitle` |

**Response 201 / 200:** `{ "id", "client_set_id", "status": "accepted", "idempotent": boolean }`

Server maps `game_id` string to Postgres `games.client_game_id` or `slug` (seed: `game-team-wed` → Beat the Clock).

## Bootstrap (optional catalog refresh)

- **HTTP:** `GET /v1/bootstrap` (no `Authorization`)
- Each `catalog.games[]` item includes `client_game_id`, `participant_count`, `current_leader` (`leaderboard_display_name`, `rep_count` or `null`), and nested `routine.phases`.
- Leader `leaderboard_display_name` matches the leaderboard route: **server-generated allowlist alias only** (pattern `^[A-Z][a-z]+[0-9]{2,4}$`); legacy/free-text stored names are replaced on read. Never the onboarding claim name. Eligible players without a valid alias are still counted in `participant_count`.
- `participant_count` / `current_leader` use the same eligibility as `GET /v1/games/:gameId/leaderboard`: published sets, household `leaderboard_opt_in`, player `show_on_leaderboard`.

## Onboarding (MVP, not wired to UI yet)

- **HTTP:** `POST /v1/onboarding/claim`
- **Body:** `display_name`, `age_band`, optional `device_install_id` (UUID), optional `invite_code`, optional `claim_secret` (≥128-bit CSPRNG, e.g. 32 random bytes as base64url; 32–256 chars)

## Seed parity

| Code | API behavior |
|------|----------------|
| `WOLVES26` | Active; `game_id` = `game-team-wed` |
| `TONYLOWE` | Active; no community game (generic titles) |
| `OLDCHALL` | `410 invite_expired` |