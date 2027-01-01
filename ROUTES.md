# Wall Star API routes (`/v1`)

OpenAPI UI: `GET /docs` when the server is running.

| Method | Path | Status |
|--------|------|--------|
| GET | `/health` | **Implemented** — liveness + DB check |
| GET | `/v1/bootstrap` | **Implemented** — full catalog (no auth): games include `client_game_id`, `participant_count`, `current_leader` (`leaderboard_display_name`, `rep_count`), embedded `routine`; lobby stats match `GET /v1/games/:gameId/leaderboard` eligibility |
| GET | `/v1/games` | Stub (501) |
| GET | `/v1/games/:gameId` | **Implemented** — public; published games only |
| GET | `/v1/games/:gameId/leaderboard` | **Implemented** — public; published sets only; paginated |
| POST | `/v1/games/:gameId/sessions` | Stub |
| GET | `/v1/sessions/:sessionId` | Stub |
| POST | `/v1/sets` | **Implemented** — device token auth; idempotent on `client_set_id`; `new_badges`, `personal_best`, `streak`, `publish_status` (see `docs/notes/set-upload-stats.md`) |
| GET | `/v1/sets/:setId` | Stub |
| GET | `/v1/routines` | **Implemented** — system catalog + optional `wst_` merges caller’s private routines |
| GET | `/v1/routines/:routineId` | **Implemented** — system or own private routine; others **404** |
| POST | `/v1/routines` | **Implemented** — `wst_` create private routine (`name`, `sets[]`) |
| PUT | `/v1/routines/:routineId` | **Implemented** — `wst_` replace own routine (soft-retires old sets) |
| DELETE | `/v1/routines/:routineId` | **Implemented** — `wst_` delete own routine (**204**) |
| POST | `/v1/routines/:routineId/runs` | **Implemented** — `wst_` record run (`client_run_id` idempotency); see `docs/notes/routines.md` |
| GET | `/v1/routines/:routineId/bests` | **Implemented** — `wst_` personal bests for own private routine |
| GET | `/v1/invites` | **Implemented** — device token; household invites |
| POST | `/v1/invites` | **Implemented** — device token; server-generated code |
| GET | `/v1/invites/resolve/:code` | **Implemented** — public invite lookup |
| POST | `/v1/invites/redeem` | **Implemented** — device token; join private group via `purpose=community` code |
| POST | `/v1/invites/:id/retry` | **Implemented** — refresh failed invite |
| POST | `/v1/onboarding/claim` | **Implemented** — household + player + device token |
| GET | `/v1/households/me/players` | **Implemented** — `wst_` or `wsp_`; profile picker (alias-only) |
| POST | `/v1/households/me/players` | **Implemented** — add player on device; sibling under-13 → pending approval |
| POST | `/v1/households/me/players/:playerProfileId/token` | **Implemented** — mint/switch `wst_` for player on install |
| POST | `/v1/households` | Stub |
| GET | `/v1/households/me` | Stub |
| GET | `/v1/parent/approvals` | **Implemented** — `wsp_`; household-scoped list (`docs/notes/parent-approvals.md`) |
| POST | `/v1/parent/approvals/:requestId/approve` | **Implemented** — `wsp_`; publishes held sets / creates group / joins group |
| POST | `/v1/parent/approvals/:requestId/deny` | **Implemented** — `wsp_`; `denied`; no membership/community created |
| GET | `/v1/parent/settings` | **Implemented** — parent bearer; `{ leaderboard_opt_in }` |
| PATCH | `/v1/parent/settings` | **Implemented** — household opt-in + all players `show_on_leaderboard`; see `docs/notes/parent-settings.md` |
| POST | `/v1/communities` | **Implemented** — `wst_` challenge create or `wsp_` team create; see `docs/notes/groups.md` |
| GET | `/v1/communities` | **Implemented** — public squads (`visibility=public`); `?mine=true` + `wst_` returns owned/joined private groups + approval requests |
| GET | `/v1/communities/:communityId` | **Implemented** — public detail + alias-only `members[]`; private groups 404 unless member |
| POST | `/v1/communities/:communityId/invites` | **Implemented** — owner (`wst_`) or coach (`wsp_`); not header-idempotent |
| POST | `/v1/communities/:communityId/join` | **Implemented** — device token; idempotent `200`; private groups `403` (invite only) |
| POST | `/v1/communities/:communityId/leave` | **Implemented** — device token; idempotent `200`; owner `409` `owner_must_transfer_or_delete` |
| GET | `/v1/approval-requests/:id` | **Implemented** — device token; caller’s own group approval status |
| GET | `/v1/feed` | **Implemented** — public; posted sets only; alias-only names; paginated (`limit`/`offset`; optional `game_id` or `community_id`) |
| POST | `/v1/feed/:eventId/reactions` | **Implemented** — device token; canned `reaction_key` only; header idempotency allowlisted |
| GET | `/v1/badges` | Stub |
| GET | `/v1/players/:playerId/badges` | **Implemented** — device token; own player only |

## Headers

- `Idempotency-Key` — opt-in response cache on allowlisted mutating routes only (`config.headerIdempotency`; see `docs/notes/idempotency.md`). Invite routes are not allowlisted.
- `Authorization` — `POST /v1/sets`, private routines (`POST|PUT|DELETE /v1/routines`, runs, bests), squad join/leave, `GET|POST /v1/invites`, and `GET /v1/players/:playerId/badges` expect `Bearer <device_token>` from claim; parent routes expect `Bearer parent:<uuid>` until real auth ships.

## Errors

All errors: `{ "code": "<stable_code>", "message": "..." }` — see `src/errors.ts`.

| `code` | HTTP | When |
|--------|------|------|
| `rate_limited` | 429 | Anonymous public reads or onboarding claim exceeded per-IP limits (see below) |

## Rate limits (anonymous / onboarding)

Per client IP via `@fastify/rate-limit` (defaults overridable by env):

| Routes | Default limit | Env |
|--------|----------------|-----|
| `GET /v1/bootstrap`, `GET /v1/games/:gameId`, `GET /v1/games/:gameId/leaderboard`, `GET /v1/communities`, `GET /v1/communities/:communityId`, `GET /v1/feed` | 120 / 1 minute | `PUBLIC_READ_RATE_LIMIT_MAX`, `PUBLIC_READ_RATE_LIMIT_WINDOW` |
| `POST /v1/onboarding/claim` | 30 / 1 minute | `ONBOARDING_CLAIM_RATE_LIMIT_MAX`, `ONBOARDING_CLAIM_RATE_LIMIT_WINDOW` |
| `POST /v1/communities/:communityId/join`, `POST /v1/communities/:communityId/leave` | 60 / 1 minute | `COMMUNITY_MUTATION_RATE_LIMIT_MAX`, `COMMUNITY_MUTATION_RATE_LIMIT_WINDOW` |
| `POST /v1/invites` | 20 / 1 minute (IP) and 10 / 1 minute (device token) | `INVITE_CREATE_RATE_LIMIT_*`, `INVITE_CREATE_DEVICE_RATE_LIMIT_*` |
| `GET /v1/invites/resolve/:code`, `POST /v1/invites/:id/retry`, `POST /v1/invites/redeem` | 120 / 1 minute (IP) | `INVITE_PUBLIC_READ_RATE_LIMIT_MAX`, `INVITE_PUBLIC_READ_RATE_LIMIT_WINDOW` |

`POST /v1/onboarding/claim` with a `purpose=community` invite code returns **400** `invite_wrong_purpose` (use `POST /v1/invites/redeem` instead).
