# Multi-player device

Several kid profiles can share one iOS install. Each profile has its own active `device_credentials` row per `(device_install_id, player_profile_id)` (migration `1735069100000`).

## Tokens

- iOS stores **one `wst_` bearer per `player_profile_id`** in the Keychain.
- `POST /v1/households/me/players/:playerProfileId/token` rotates only that player’s credential on the given install; sibling tokens on the same install stay valid.
- `POST /v1/onboarding/claim` replay still follows `device_install_claims` (first claimant only) and rotates that player’s token via the same per-player revoke path.

## Adding players

`POST /v1/households/me/players` is rate-limited like onboarding claim. The `device_install_id` must already belong to the caller's household: for `wst_`, it must match the credential's bound install; for `wsp_`, the install is owned by the `device_install_claims` row when present (claim household only); otherwise an active credential for that household on the install. Claim replay accepts a bearer only when that credential's `household_id` matches the install claim row.

| Actor | Under-13 | Result |
|-------|----------|--------|
| Parent `wsp_` | yes | `status: active`, `onboarding_claim` inserted as **approved** (`resolved_at` set; `decided_by_parent_account_id` in payload) |
| Sibling `wst_` | yes | `status: pending_parent_approval`, `onboarding_claim` like first-time claim; sets held until approve |
| Either | 13+ | `status: active` |

Household cap: `HOUSEHOLD_PLAYER_LIMIT_MAX` (default **8**) → **409** `household_player_limit`.

## Profile picker

`GET /v1/households/me/players` returns **alias** (leaderboard rules on Beat the Clock seed game), `avatar_emoji`, and `status` (`active` | `pending_parent_approval`). Never `display_name` or `is_under_13`.

## Errors

| HTTP | `code` | When |
|------|--------|------|
| 403 | `forbidden` | `wst_` token mint with `device_install_id` not matching the caller’s bound install |
| 404 | `not_found` | Player not in caller’s household |
| 409 | `household_player_limit` | At cap |
