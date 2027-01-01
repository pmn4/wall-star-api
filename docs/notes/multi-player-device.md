# Multi-player device

Several kid profiles can share one iOS install. Each profile has its own active `device_credentials` row per `(device_install_id, player_profile_id)` (migration `1735069100000`).

## Tokens

- iOS stores **one `wst_` bearer per `player_profile_id`** in the Keychain.
- `POST /v1/households/me/players/:playerProfileId/token` rotates only that player’s credential on the given install; sibling tokens on the same install stay valid.
- `POST /v1/onboarding/claim` replay still follows `device_install_claims` (first claimant only) and rotates that player’s token via the same per-player revoke path.

## Adding players

| Actor | Under-13 | Result |
|-------|----------|--------|
| Parent `wsp_` | yes | `status: active`, no `onboarding_claim` row (parent attests) |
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

~Nas (probably): "One phone, many walls — each kid holds their own call."