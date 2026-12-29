# Onboarding claim & device token auth

## Claim (`POST /v1/onboarding/claim`)

Creates or attaches to a household:

- **New household:** no `invite_code`, or unknown code.
- **Attach:** valid `invite_code` joins the invite’s `household_id`.

Always creates a new `player_profiles` row, `parent_settings` (if missing), and a `device_credentials` row (SHA-256 hash only).

Under-13 players (`age_band` omitted or `under13`) get a `parent_approval_requests` row (`request_type`: `onboarding_claim`, `status`: `pending`).

Response includes plaintext `device_token` once (`wst_…` prefix).

### Idempotency (`device_install_id`)

When `device_install_id` (UUID) is present:

- **First claim:** `201 Created` — new household/player, mapping row in `device_install_claims`, new device credential.
- **Replay (same install):** `200 OK` — same `household_id`, `player_profile_id`, and pending `parent_approval_request_id` (if any). No new player, household, or approval row. Invite `use_count` is not incremented on replay.
- **Token rotation:** each replay revokes prior active credentials for that `device_install_id` and returns a fresh `device_token`. The previous token returns `401` on `/v1/sets`.
- **Concurrency:** `pg_advisory_xact_lock` plus `device_install_claims` primary key prevent duplicate players from parallel claims.

Claims **without** `device_install_id` keep the prior behavior (every request creates a new player).

### Validation

- `age_band` must be a string when provided; non-string values → `400` `validation_error`.

## Device auth (`POST /v1/sets`)

Header: `Authorization: Bearer <device_token>` (value from claim).

- `client_player_id` is required, must be a UUID, and must equal the token’s player (403 otherwise).
- Sets never use demo/fallback player ids.
- `published_to_leaderboard` is `false` while onboarding approval is pending; `true` for teen (`age_band` not under-13) on create.
- Response `status`: `posted` | `held_for_parent` | `rejected`.

## Parent approve (`POST /v1/parent/approvals/:requestId/approve`)

Auth: `Authorization: Bearer parent:<parent_accounts.id>` (stub until Sign in with Apple). **Enabled only when `NODE_ENV` is `development` or `test`**; otherwise `501` (unset `NODE_ENV`, `staging`, typos, and `production` all count as disabled).

- Malformed UUID after `parent:` → **401** (before DB lookup).
- Unknown or forged `parent:` ids (e.g. the child’s `household_id`) → **401**.
- Device token (`Bearer wst_…`) on parent routes → **403**.

Parent must belong to the same `household_id` as the approval request (via `parent_accounts.household_id`).

On success: request → `approved`, unpublished sets for that player → `published_to_leaderboard = true`.

## State (this branch)

Migrations: `1735065900000_device-credentials.cjs`, `1735066000000_device-install-claims.cjs`. Integration tests in `tests/claim-auth.integration.test.ts`.

## Deploy note

Heroku sets `NODE_ENV=production` by default for Node apps; this repo’s `Procfile` does not override it (only `release` and `web` commands). Stub parent approve stays disabled on Heroku unless `NODE_ENV` is explicitly changed.