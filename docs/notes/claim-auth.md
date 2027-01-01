# Onboarding claim & device token auth

## Claim (`POST /v1/onboarding/claim`)

Creates or attaches to a household:

- **New household:** no `invite_code`, or unknown code.
- **Attach:** valid `invite_code` joins the invite’s `household_id`.

Always creates a new `player_profiles` row (unless replaying an existing `device_install_id` with proof), `parent_settings` (if missing), and a `device_credentials` row (SHA-256 hash only).

Under-13 players (`age_band` omitted or `under13`) get a `parent_approval_requests` row (`request_type`: `onboarding_claim`, `status`: `pending`).

Response includes plaintext `device_token` once (`wst_…` prefix).

### Request fields

| Field | Type | Required | Rules |
|-------|------|----------|--------|
| `display_name` | string | yes | Non-empty after trim |
| `age_band` | string | no | If present, must be string |
| `device_install_id` | string | no | If present, must be UUID string |
| `invite_code` | string | no | If present, must be string |
| `claim_secret` | string | no | If present, **32–256 characters**. Clients **must** generate it from **≥128 bits of CSPRNG** (e.g. Node `randomBytes(32).toString("base64url")` or Swift `SecRandomCopyBytes` → base64url). Store in Keychain. |

Headers:

| Header | When |
|--------|------|
| `Authorization: Bearer <device_token>` | Optional; **required** to replay an install that has **no** stored `claim_secret_hash` (first claim omitted `claim_secret`) |

### First claim (`201 Created`)

Body: all fields as above. When `device_install_id` is set:

- Inserts `device_install_claims` (+ optional `claim_secret_hash` = SHA-256 of `claim_secret`).
- If `claim_secret` omitted on first claim, `claim_secret_hash` stays `null` — **later tokenless retries cannot use `claim_secret`**; only `Authorization: Bearer` on the active credential works.

Success body:

```json
{
  "player_profile_id": "<uuid>",
  "household_id": "<uuid>",
  "device_token": "wst_…",
  "display_name": "<string>",
  "age_band": "under13|teen|…",
  "account_state": "pending_parent_approval|approved",
  "parent_approval_request_id": "<uuid>|null"
}
```

### Authenticated replay (`200 OK`)

Same `device_install_id` already claimed. Proof of possession (**one of**):

1. `Authorization: Bearer <current unrevoked device_token>` for that install, or
2. `claim_secret` matching the stored hash (lost-response / offline retry).

On success: same `player_profile_id` / `household_id`; **token rotation** (old credential revoked, new `device_token` in body). `account_state` follows latest onboarding approval status (not `is_under_13` alone).

When `claim_secret_hash` was never stored (first claim omitted `claim_secret`) but the client proves replay with `Authorization: Bearer`, a **`claim_secret` in the same request** is hashed and stored **once** (never overwrites an existing hash) so lost-response `claim_secret` replay works later.

### `claim_secret` replay (`200 OK`)

Same as authenticated replay, using body `claim_secret` only (no Bearer). Use when the client never persisted the token (network dropped before response).

### `409 already_claimed`

Missing/wrong proof (unknown secret, wrong Bearer, another install’s token, or tokenless retry when no `claim_secret_hash` was stored):

```json
{ "code": "already_claimed", "message": "This device install is already claimed" }
```

No `device_token`, ids, `display_name`, or `parent_approval_request_id`. **No credential revocation.**

### Claims without `device_install_id`

Unchanged: every request creates a new player (no install binding).

### Concurrency

`pg_advisory_xact_lock` + `device_install_claims` PK + partial unique on active credentials.

## Device auth (`POST /v1/sets`)

Header: `Authorization: Bearer <device_token>` (value from claim).

- `client_player_id` is required, must be a UUID, and must equal the token’s player (403 otherwise).
- Sets never use demo/fallback player ids.
- `published_to_leaderboard` is `false` while onboarding approval is pending; `true` for teen (`age_band` not under-13) on create.
- Response `status`: `posted` | `held_for_parent` | `rejected`.

## Parent approvals

`wsp_` household auth in all environments. List/approve/deny: `docs/notes/parent-approvals.md`. Fixtures may use `Bearer parent:<uuid>` only when `NODE_ENV` is `development` or `test`.

## iOS (Plumb)

- Generate `claim_secret` once per install; persist in **Keychain** alongside the device token.
- **Retry claim** must send the stored `claim_secret` and/or `Authorization: Bearer <device_token>`.
- Do not retry bare `device_install_id` alone — that returns `409` without leaking account details.

## Migrations

`1735065900000_device-credentials.cjs`, `1735066000000_device-install-claims.cjs` (backfill; may set `revoked_at` on duplicate active creds per install), `1735066100000_device-install-claim-secret.cjs`.

## Deploy note

Production uses `wsp_` tokens from `POST /v1/parent/session` (or future Sign in with Apple); approve/deny/list are not env-gated.
