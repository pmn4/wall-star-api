# Invites (list, create, resolve)

## `created_by_player_profile_id`

Migration `1735066900000_invites-created-by.cjs` adds nullable `created_by_player_profile_id`. **No backfill:** seed and legacy rows (`WOLVES26`, `OLDCHALL`, etc.) keep `created_by` NULL. Public `inviter_name` is only resolved when `created_by` is set and the creator passes leaderboard visibility rules.

New invites from `POST /v1/invites` always set `created_by` to the authenticated player.

## Expiry

An invite is unavailable when `expires_at <= now()` (inclusive), `max_uses = 0`, or `use_count >= max_uses` (with `max_uses > 0`). JavaScript (`isInviteUnavailable`) and onboarding SQL use the same `expires_at <= now()` rule.

## Rate limits

| Route | Limit |
|-------|--------|
| `POST /v1/invites` | Per IP + per device token |
| `GET /v1/invites/resolve/:code`, `POST /v1/invites/:id/retry` | Per IP (`INVITE_PUBLIC_READ_RATE_LIMIT_*`) |

## Idempotency-Key

Invite routes (`POST /v1/invites`, `POST /v1/invites/:id/retry`, and `GET /v1/invites/resolve/:code`) do **not** set `config.headerIdempotency`. The middleware ignores the header on those paths: no cache rows and no replayed invite payloads (including `code`).