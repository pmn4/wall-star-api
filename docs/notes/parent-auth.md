# Parent auth (link code + bearer credentials)

## Overview

Under-13 players need **verifiable parental consent** before scores or aliases appear on public surfaces (leaderboard, feed, communities). Teens (`age_band` not under-13) are not gated by household consent.

- **Self-link (internal / invite v0):** child device mints a short-lived link code; parent exchanges it for a `wsp_…` bearer token. Records `consent_method = unverified` — **not** production VPC.
- **Production path:** parent-authenticated **email plus** or **text plus** via `/v1/parent/consent/*` → `consent_method` `email_plus` or `text_plus` with `consent_verified_at`.

Trust decisions live in:

- `consentMethodSatisfiesUnder13Gate(method)` (alias `isCoppaVerifiedConsent`) — `email_plus` / `text_plus` with `consent_verified_at`
- `canPublishForPlayer` / `playerPassesPublishGateSql()` — under-13 publish + public visibility
- `isAllowUnverifiedU13Consent()` — env flag `ALLOW_UNVERIFIED_U13_CONSENT` (exactly `true`); when on, `unverified` counts for the gate and self-link routes are enabled

## Env

| Variable | Values | Effect |
|----------|--------|--------|
| `ALLOW_UNVERIFIED_U13_CONSENT` | unset / `true` | Default off. When `true`, enables self-link routes and allows `unverified` to satisfy the under-13 gate. |
| `CONSENT_MESSAGE_SENDER` | unset / `memory` | Default **disabled** (503 on consent start). `memory` captures outbound messages in tests. |
| `CONSENT_FOLLOWUP_DELAY` | ms or seconds | Default 24h. Delay before delayed follow-up confirmation job sends revoke affordance. |

## Endpoints

### Self-link (invite v0)

See previous sections: `POST /v1/households/me/parent-link-code`, `POST /v1/parent/session`.

### Email plus / text plus (production VPC)

All start/confirm (code path) routes require `Authorization: Bearer wsp_…`.

#### `POST /v1/parent/consent/start`

- **Body:** `{ "channel": "email"|"sms", "destination": "<parent email or E.164>", "adult_signal": { "source": "apple_declared_age_range", "age_range": "18+" } }`
- **422** if `age_range` is not exactly `18+` or adult_signal missing/invalid.
- **503** `{ "code": "consent_delivery_unavailable" }` when no sender configured.
- **429** per-IP and per-parent rate limits (same pattern as link codes).
- Revokes prior pending requests for that parent. Code TTL **30 minutes**.

#### `POST /v1/parent/consent/confirm`

- **Body:** `{ "code": "<string>" }` with parent auth, **or** `{ "link_token": "<string>" }` without auth.
- Sets `parent_accounts.consent_method` to `email_plus` or `text_plus`, `consent_verified_at`, and schedules `followup_due_at`.

#### `POST /v1/parent/consent/revoke`

- **Body:** `{ "revoke_token": "<string>" }` — no auth. Idempotent. Resets consent to `revoked`, clears VPC fields, clears private group names, and sets household `leaderboard_opt_in` plus every player’s `show_on_leaderboard` to **false** (see `docs/notes/parent-settings.md`).

### Parent routes (existing)

- **Auth:** `Authorization: Bearer wsp_…` (hashed in `parent_credentials`)
- **Dev/test only:** `Bearer parent:<uuid>` stub (rejected when `NODE_ENV=production`)
- **Household settings:** `GET` / `PATCH /v1/parent/settings` — see `docs/notes/parent-settings.md`

## Follow-up job

Send due follow-ups (once each) with revoke tokens:

```bash
npm run consent:followups
```

Uses `DATABASE_URL` and `CONSENT_MESSAGE_SENDER` (must be a real provider in production). No Heroku scheduler config in-repo — run on your scheduler/cron.

Implementation: `sendDueConsentFollowups(pool, sender, now)` in `internal/privacy/consentFollowupJob.ts`.

## Onboarding fields

- `age_source` on `player_profiles`; under-13 gating uses `playerRequiresParentHold(age_band, age_source)` in `src/ageBand.ts`

## Approve behavior

`POST /v1/parent/approvals/:id/approve` for `onboarding_claim` and group types re-checks `canPublishForPlayer` inside the transaction. When consent is insufficient, the handler returns **403** `parent_consent_required` and leaves the row `pending` (no set publish, membership, or invite side effects). When consent passes, onboarding approve sets status to `approved` and publishes held sets.

## Auditing unverified households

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

## Migrations

- `1735067600000_parent-link-credentials-consent.cjs` — link codes, credentials, consent columns
- `1735067700000_parent-consent-email-text-plus.cjs` — `parent_consent_requests`, `email_plus` / `text_plus` on `consent_method` CHECK
