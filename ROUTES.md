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
| GET | `/v1/routines` | Stub |
| GET | `/v1/routines/:routineId` | Stub |
| POST | `/v1/invites` | Stub |
| GET | `/v1/invites/resolve/:code` | **Implemented** — public invite lookup |
| POST | `/v1/invites/:id/retry` | **Implemented** — refresh failed invite |
| POST | `/v1/onboarding/claim` | **Implemented** — household + player + device token |
| POST | `/v1/households` | Stub |
| GET | `/v1/households/me` | Stub |
| GET | `/v1/parent/approvals` | Stub + **parent guard** |
| POST | `/v1/parent/approvals/:requestId/approve` | **Implemented** — publishes held sets |
| POST | `/v1/parent/approvals/:requestId/deny` | Stub |
| GET | `/v1/parent/settings` | Stub + **parent guard** |
| PATCH | `/v1/parent/settings` | Stub |
| GET | `/v1/communities` | Stub |
| GET | `/v1/communities/:communityId` | Stub |
| POST | `/v1/communities/:communityId/join` | Stub |
| GET | `/v1/feed` | Stub |
| POST | `/v1/feed/:eventId/reactions` | Stub |
| GET | `/v1/badges` | Stub |
| GET | `/v1/players/:playerId/badges` | **Implemented** — device token; own player only |

## Headers

- `Idempotency-Key` — recorded on mutating routes (stub persistence in `idempotency_keys`).
- `Authorization` — `POST /v1/sets` and `GET /v1/players/:playerId/badges` expect `Bearer <device_token>` from claim; parent routes expect `Bearer parent:<uuid>` until real auth ships.

## Errors

All errors: `{ "code": "<stable_code>", "message": "..." }` — see `src/errors.ts`.

| `code` | HTTP | When |
|--------|------|------|
| `rate_limited` | 429 | Anonymous public reads or onboarding claim exceeded per-IP limits (see below) |

## Rate limits (anonymous / onboarding)

Per client IP via `@fastify/rate-limit` (defaults overridable by env):

| Routes | Default limit | Env |
|--------|----------------|-----|
| `GET /v1/bootstrap`, `GET /v1/games/:gameId`, `GET /v1/games/:gameId/leaderboard` | 120 / 1 minute | `PUBLIC_READ_RATE_LIMIT_MAX`, `PUBLIC_READ_RATE_LIMIT_WINDOW` |
| `POST /v1/onboarding/claim` | 30 / 1 minute | `ONBOARDING_CLAIM_RATE_LIMIT_MAX`, `ONBOARDING_CLAIM_RATE_LIMIT_WINDOW` |