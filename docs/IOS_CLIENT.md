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
| `invite_wrong_purpose` | 400 | Community code on onboarding claim; use `POST /v1/invites/redeem` |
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
- Leader `leaderboard_display_name` matches the leaderboard route: served from `source = generated` allowlist rows when present, otherwise a stable ephemeral allowlist alias (reads never mutate stored rows). Never the onboarding claim name or legacy `display_name` values.
- `participant_count` / `current_leader` use the same eligibility as `GET /v1/games/:gameId/leaderboard`: published sets, household `leaderboard_opt_in`, player `show_on_leaderboard`.

## Private groups

Device `wst_` for challenge flows; parent `wsp_` for team coach flows. Full contract: `docs/notes/groups.md`.

| Route | Auth | Notes |
|-------|------|--------|
| `POST /v1/communities` | `wst_` or `wsp_` | Challenge vs team `kind`; under-13 create → `202` + `approval_request_id` |
| `GET /v1/communities?mine=true` | `wst_` | `{ communities[], requests[] }` for private groups + approvals |
| `POST /v1/communities/:id/invites` | `wst_` owner / `wsp_` coach | `{ invite: { id, code, url, expires_at, max_uses } }` |
| `POST /v1/invites/redeem` | `wst_` | Community codes only; under-13 → `202` |
| `GET /v1/approval-requests/:id` | `wst_` | Own requests only |

New error codes: `adult_signal_required` (403), `owner_must_transfer_or_delete` (409).

## Onboarding (MVP, not wired to UI yet)

- **HTTP:** `POST /v1/onboarding/claim`
- **Body:** `display_name`, `age_band`, optional `device_install_id` (UUID), optional `invite_code`, optional `claim_secret` (≥128-bit CSPRNG, e.g. 32 random bytes as base64url; 32–256 chars)

## Multi-player on one device

One physical install can hold **one `wst_` token per player profile** (Keychain entry keyed by `player_profile_id`). Siblings switch profiles without parent auth; adding a new under-13 player from a sibling device token still requires parent approval.

| Route | Auth | Notes |
|-------|------|--------|
| `GET /v1/households/me/players` | `wst_` or `wsp_` | `{ players: [{ player_profile_id, alias, avatar_emoji, status }] }` — no `display_name` |
| `POST /v1/households/me/players` | `wst_` or `wsp_` | Body: `display_name`, `age_band`, `age_source?`, `device_install_id`; returns new `device_token` |
| `POST /v1/households/me/players/:id/token` | `wst_` or `wsp_` | Body or `X-Device-Install-Id`: `device_install_id`; `{ device_token }` — revokes only that player’s prior token on the install |

`device_install_claims` still binds the **first** claimed player per install (`POST /v1/onboarding/claim` replay returns that player). Details: `docs/notes/multi-player-device.md`.

## Parent approval queue

Linked parents (`Authorization: Bearer wsp_…`). Full contract: `docs/notes/parent-approvals.md`.

### `GET /v1/parent/approvals`

Optional `?status=pending|approved|denied` (default `pending`).

**200:** `{ "approvals": [ { "approval_request_id", "request_type", "player_profile_id", "player_alias", "created_at", "status", "summary" } ] }` — household only, newest first, max 100.

### `POST /v1/parent/approvals/:requestId/approve`

**200** when pending and allowed. **404** for unknown id or another household. **409** when not pending. **403** `parent_consent_required`; **410** `invite_expired` on stale `group_join`.

### `POST /v1/parent/approvals/:requestId/deny`

**200** `{ "id", "status": "denied", "request_type" }`. **404** / **409** same semantics as approve.

## Parent household settings

Linked parents (`Authorization: Bearer wsp_…`).

### `GET /v1/parent/settings`

**Response 200:**

```json
{ "leaderboard_opt_in": false }
```

### `PATCH /v1/parent/settings`

**Body:**

```json
{ "leaderboard_opt_in": true }
```

Updates household `leaderboard_opt_in` and sets `player_game_privacy.show_on_leaderboard` to the same value for **every** player in the household (does not change `show_display_name_publicly` or `set_records.published_to_leaderboard`). Players added later stay off leaderboards until the parent PATCHes `true` again.

| HTTP | `code` |
|------|--------|
| 400 | `validation_error` |
| 401 | `unauthorized` |
| 403 | `parent_consent_required` (under-13 without VPC when opting in) |

`GET` does not return **404** when settings are missing; use `leaderboard_opt_in: false` instead.

## Parent private group name

Linked parents (`Authorization: Bearer wsp_…`); kid device tokens receive **403** on these routes.

### `PATCH /v1/parent/players/:playerProfileId/private-group-name`

**Body:**

```json
{
  "private_group_name_visible": true,
  "private_group_name": "Jamie"
}
```

- `private_group_name_visible` (required boolean): `false` deletes stored name and source server-side in the same update.
- `private_group_name` (optional string, 1–20 chars trimmed): required when turning visibility on and no name is stored; validation rejects control chars, URLs, emails, and phone-like patterns.

**Response 200:**

```json
{
  "player_profile_id": "<uuid>",
  "private_group_name_visible": true,
  "private_group_name": "Jamie",
  "private_group_name_source": "parent"
}
```

When visibility is off, `private_group_name` and `private_group_name_source` are `null`.

| HTTP | `code` |
|------|--------|
| 400 | `validation_error` |
| 401 | `unauthorized` |
| 403 | `forbidden` (device token) |
| 404 | `not_found` (player not in parent household) |
| 422 | `validation_error` (visible true without a name) |

### `GET /v1/parent/players/:playerProfileId/private-groups`

Lists communities where members would see the parent-set name (active membership + visibility + consent gate).

**Response 200:**

```json
{
  "player_profile_id": "<uuid>",
  "private_groups": [
    { "community_id": "<uuid>", "display_name": "Squad title from communities.name" }
  ]
}
```

### Community reads with private names

`GET /v1/communities` and `GET /v1/communities/:communityId` accept an **optional** device `Authorization` header. Without it, responses use aliases only. With a valid `wst_` token, names may show the parent-set label **only** for communities the viewer belongs to (same rules as above). Public game leaderboard, feed, bootstrap, and invite resolve **never** include the parent-set string.

## Private routines (device token)

Private routines are never in bootstrap; list them with `GET /v1/routines` when authenticated. Full spec: `docs/notes/routines.md`.

### `POST /v1/routines`

**Headers:** `Authorization: Bearer wst_…`

**Body:**

```json
{
  "name": "Pre-game",
  "sets": [
    {
      "hand": "right",
      "style": "standard",
      "goal": { "type": "for_time", "reps": 20 }
    }
  ]
}
```

`style` is optional (defaults to `standard`). `goal.type` is `for_time` | `max_reps` | `streak` with the fields documented in `docs/notes/routines.md`.

**Response 201:** `{ "routine": { "id", "name", "owner": "me", "sets": [{ "id", "position", "hand", "style", "goal" }] } }`

### `GET /v1/routines` / `GET /v1/routines/:id`

Optional `wst_` on list. System entries use `owner: "system"` and `phases[]` (bootstrap shape). Own entries use `owner: "me"` and `sets[]`. Another player’s private id returns **404**.

### `PUT /v1/routines/:id` / `DELETE /v1/routines/:id`

Owner only; others **404**. `PUT` replaces `name` and `sets` (old set rows are retired, not deleted, so history/bests remain).

### `POST /v1/routines/:id/runs`

**Body:**

```json
{
  "client_run_id": "<uuid>",
  "started_at": "<iso8601>",
  "completed_at": "<iso8601>",
  "results": [
    { "routine_set_id": "<uuid>", "elapsed_ms": 12000, "completed": true }
  ]
}
```

Metric fields depend on each set’s `goal.type` (`elapsed_ms`, `reps`, or `longest_streak`). Replay with the same `client_run_id` → **200** with `idempotent: true` (same `run_id`).

**Response 201:** `{ "run_id", "new_bests": [...], "idempotent": false }`

### `GET /v1/routines/:id/bests`

Own private routines only (**404** for others). **200:**

```json
{
  "routine_best": { "total_elapsed_ms", "run_id", "achieved_at" },
  "set_bests": [
    {
      "routine_set_id": "<uuid>",
      "goal_type": "for_time",
      "best": { "elapsed_ms": 12000 },
      "run_id": "<uuid>",
      "achieved_at": "<iso8601>"
    }
  ]
}
```

Either `routine_best` or individual `set_bests[].best` may be `null` when no qualifying runs exist.

## Seed parity

| Code | API behavior |
|------|----------------|
| `WOLVES26` | Active; `game_id` = `game-team-wed` |
| `TONYLOWE` | Active; no community game (generic titles) |
| `OLDCHALL` | `410 invite_expired` |
