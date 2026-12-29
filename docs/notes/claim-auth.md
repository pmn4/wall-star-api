# Onboarding claim & device token auth

## Claim (`POST /v1/onboarding/claim`)

Creates or attaches to a household:

- **New household:** no `invite_code`, or unknown code.
- **Attach:** valid `invite_code` joins the invite’s `household_id`.

Always creates a new `player_profiles` row, `parent_settings` (if missing), and a `device_credentials` row (SHA-256 hash only).

Under-13 players (`age_band` omitted or `under13`) get a `parent_approval_requests` row (`request_type`: `onboarding_claim`, `status`: `pending`).

Response includes plaintext `device_token` once (`wst_…` prefix).

## Device auth (`POST /v1/sets`)

Header: `Authorization: Bearer <device_token>` (value from claim).

- `client_player_id` is required, must be a UUID, and must equal the token’s player (403 otherwise).
- Sets never use demo/fallback player ids.
- `published_to_leaderboard` is `false` while onboarding approval is pending; `true` for teen (`age_band` not under-13) on create.
- Response `status`: `posted` | `held_for_parent` | `rejected`.

## Parent approve (`POST /v1/parent/approvals/:requestId/approve`)

Auth: `Authorization: Bearer parent:<parent_accounts.id>` (stub until Sign in with Apple). **Enabled only when `NODE_ENV` is `development` or `test`**; otherwise `501` (unset NODE_ENV counts as disabled).

- Unknown or forged `parent:` ids (e.g. the child’s `household_id`) → **401**.
- Device token (`Bearer wst_…`) on parent routes → **403**.

Parent must belong to the same `household_id` as the approval request (via `parent_accounts.household_id`).

On success: request → `approved`, unpublished sets for that player → `published_to_leaderboard = true`.

## State (this branch)

Implemented with additive migration `1735065900000_device-credentials.cjs`. Integration tests in `tests/claim-auth.integration.test.ts`.