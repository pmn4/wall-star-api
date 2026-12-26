# wall-star-api

Backend for **Wall Star** — COPPA-safe lacrosse wall-ball (offline-first client, sync/invites/leaderboards on server).

| Choice | Decision |
|--------|----------|
| Language / HTTP | **TypeScript** + **Fastify** |
| Database | **PostgreSQL** (canonical schema) |
| Local DB | `docker compose` |
| Migrations | **node-pg-migrate** (`migrations/*.cjs`) |

## Specs

Product specs (API §4–§6, data model, privacy §7) live in the Wall Star backend project docs. Add your Google Doc links here when published:

- API & Sync — _link TBD_
- Data model — _link TBD_
- Privacy & COPPA — _link TBD_

Client reference: [`pmn4/wall-star-ios`](https://github.com/pmn4/wall-star-ios) (`WallStar/Services/Protocols.swift`, `SeedData.swift`).

## Quickstart

```bash
cp .env.example .env
docker compose up -d
npm install
export DATABASE_URL_MIGRATE=postgres://wallstar:wallstar@localhost:5432/wallstar
npm run migrate
npm run dev
```

Verify:

```bash
curl -s http://127.0.0.1:3000/health
curl -s http://127.0.0.1:3000/v1/bootstrap | jq '.catalog.games'
```

Route table: [ROUTES.md](./ROUTES.md). Swagger UI: http://127.0.0.1:3000/docs

**Admin dashboard** (team login): http://127.0.0.1:3000/admin — set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` (see `.env.example`).

iOS field mapping: [docs/IOS_CLIENT.md](./docs/IOS_CLIENT.md).

## Architecture

```mermaid
flowchart LR
  iOS[wall-star-ios] -->|HTTPS /v1| API[Fastify API]
  API --> PG[(PostgreSQL)]
  API --> POL[internal/privacy stubs]
  PG --> MIG[node-pg-migrate]
```

## Privacy / COPPA (scaffold)

- `internal/privacy/displayNameForViewer.ts` — redaction policy stub.
- `internal/privacy/parentRouteGuard.ts` — parent-only route guard stub.
- Before release, run the **negative-test checklist** from Privacy spec §7 (parent approval, under-13 name redaction, taunt allowlist). _Checklist doc link TBD._

## MVP deferrals

- Sign in with Apple / email magic link (stub tokens only).
- Real `POST /v1/sets` multipart upload + `client_set_id` dedupe logic.
- Leaderboard aggregation, feed publishing, and approval state machine.
- Audit log writes on sensitive actions.
- Production auth middleware and rate limiting.

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev` | API with hot reload (`tsx`) |
| `npm run migrate` | Apply SQL migrations |
| `npm test` | Unit tests (vitest) |
| `npm run lint` | ESLint |