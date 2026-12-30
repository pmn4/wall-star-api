# Parent auth (link code + bearer credentials)

## Overview

Under-13 players need **verifiable parental consent** before scores or aliases appear on public surfaces (leaderboard, feed, communities). Teens (`age_band` not under-13) are not gated by household consent.

- **Self-link (internal / invite v0):** child device mints a short-lived link code; parent exchanges it for a `wsp_…` bearer token. Records `consent_method = unverified` — **not** COPPA-verified.
- **Production path (planned):** third-party VPC calls `consentMethodForSuccessfulVerification({ method, verifier, verifiedAt, vendorRef })` in `internal/privacy/parentConsent.ts` with an explicit `method` from the COPPA-verified subset only.

Trust decisions live in:

- `isCoppaVerifiedConsent(method)` — which methods count as FTC-grade verified
- `canPublishForPlayer` / `playerPassesPublishGateSql()` — under-13 publish + public visibility
- `isAllowUnverifiedU13Consent()` — env flag `ALLOW_UNVERIFIED_U13_CONSENT` (exactly `true`); when on, `unverified` counts for the gate and self-link routes are enabled

## Env

| Variable | Values | Effect |
|----------|--------|--------|
| `ALLOW_UNVERIFIED_U13_CONSENT` | unset / `true` | Default off. When `true`, enables `POST /v1/households/me/parent-link-code` and `POST /v1/parent/session`, and allows `unverified` consent to satisfy the under-13 gate. `legacy_stub_unverified` never satisfies the gate. |

## Endpoints

### `POST /v1/households/me/parent-link-code`

- **Auth:** `Authorization: Bearer wst_…` (child device token)
- **When disabled:** `404` `{ "code": "not_found", … }`
- **Success `201`:** `{ "code": "<10-char Crockford base32>", "expires_at": "<ISO8601>" }` — plaintext code shown once; stored as SHA-256 hash only. TTL **15 minutes**. New code revokes prior unused codes for the household.

### `POST /v1/parent/session`

- **Auth:** none
- **Body:** `{ "code": "<string>" }`
- **When disabled:** `404`
- **Success `201`:** `{ "parent_token": "wsp_…", "parent_account_id", "household_id", "consent_method": "unverified" }`
- **Invalid / expired / used / revoked code:** `401` `{ "code": "unauthorized", "message": "Invalid or expired link code" }` (same body for all cases)
- **Not on** header idempotency allowlist

### Parent routes (existing)

- **Auth:** `Authorization: Bearer wsp_…` (hashed in `parent_credentials`)
- **Dev/test only:** `Bearer parent:<uuid>` stub (rejected when `NODE_ENV=production`)
- Child `wst_…` on parent routes → `403`

## Onboarding fields

- `age_source` (optional): `self_declared` (default), `apple_declared`, `apple_confirmed` — stored on `player_profiles`; under-13 gating uses `playerRequiresParentHold(age_band, age_source)` in `src/ageBand.ts`

## Approve behavior

`POST /v1/parent/approvals/:id/approve` (dev/test today) always sets approval to `approved`. **Set publish + feed side effects run only when `canPublishForPlayer` is true.** Response includes `sets_published: boolean`.

## Auditing unverified households

Read-only query (requires DB access; no secrets):

```sql
SELECT pa.household_id::text,
       pa.id::text AS parent_account_id,
       pa.created_at,
       COUNT(pp.id)::int AS under_13_player_count
FROM parent_accounts pa
LEFT JOIN player_profiles pp
  ON pp.household_id = pa.household_id AND pp.is_under_13 = true
WHERE pa.consent_method = 'unverified'
GROUP BY pa.id, pa.household_id, pa.created_at
ORDER BY pa.created_at DESC;
```

Uses index `parent_accounts_consent_method` (column `consent_method`).

## Migrations

`1735067600000_parent-link-credentials-consent.cjs` — `household_link_codes`, `parent_credentials`, `parent_accounts.consent_method` / `consent_verified_at`, `player_profiles.age_source`. Existing `parent_accounts` backfilled to `legacy_stub_unverified`.