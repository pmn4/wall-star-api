# Wall Star API routes (`/v1`)

OpenAPI UI: `GET /docs` when the server is running.

| Method | Path | Status |
|--------|------|--------|
| GET | `/health` | **Implemented** — liveness + DB check |
| GET | `/v1/bootstrap` | **Implemented** — catalog from Postgres seed |
| GET | `/v1/games` | Stub (501) |
| GET | `/v1/games/:gameId` | Stub |
| GET | `/v1/games/:gameId/leaderboard` | Stub |
| POST | `/v1/games/:gameId/sessions` | Stub |
| GET | `/v1/sessions/:sessionId` | Stub |
| POST | `/v1/sets` | Stub (idempotency via `client_set_id` + `Idempotency-Key` planned) |
| GET | `/v1/sets/:setId` | Stub |
| GET | `/v1/routines` | Stub |
| GET | `/v1/routines/:routineId` | Stub |
| POST | `/v1/invites` | Stub |
| GET | `/v1/invites/:code` | Stub |
| POST | `/v1/onboarding/claim` | Stub |
| POST | `/v1/households` | Stub |
| GET | `/v1/households/me` | Stub |
| GET | `/v1/parent/approvals` | Stub + **parent guard** |
| POST | `/v1/parent/approvals/:requestId/approve` | Stub |
| POST | `/v1/parent/approvals/:requestId/deny` | Stub |
| GET | `/v1/parent/settings` | Stub + **parent guard** |
| PATCH | `/v1/parent/settings` | Stub |
| GET | `/v1/communities` | Stub |
| GET | `/v1/communities/:communityId` | Stub |
| POST | `/v1/communities/:communityId/join` | Stub |
| GET | `/v1/feed` | Stub |
| POST | `/v1/feed/:eventId/reactions` | Stub |
| GET | `/v1/badges` | Stub |
| GET | `/v1/players/:playerId/badges` | Stub |

## Headers

- `Idempotency-Key` — recorded on mutating routes (stub persistence in `idempotency_keys`).
- `Authorization` — parent routes expect `Bearer parent:<uuid>` until real auth ships.

## Errors

All errors: `{ "code": "<stable_code>", "message": "..." }` — see `src/errors.ts`.