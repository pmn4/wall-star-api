# Parent approval queue (`wsp_`)

Linked parents use a household-scoped queue of `parent_approval_requests`. All routes require `Authorization: Bearer wsp_…` (hashed `parent_credentials`). Dev/test may also accept `Bearer parent:<uuid>` for fixtures only.

## List — `GET /v1/parent/approvals`

| Query | Default | Values |
|-------|---------|--------|
| `status` | `pending` | `pending` \| `approved` \| `denied` |

**200**

```json
{
  "approvals": [
    {
      "approval_request_id": "<uuid>",
      "request_type": "onboarding_claim | group_create | group_join",
      "player_profile_id": "<uuid>",
      "player_alias": "Star4821",
      "created_at": "<iso8601>",
      "status": "pending",
      "summary": {}
    }
  ]
}
```

Newest first, max **100** rows, **only** the authenticated parent’s `household_id`.

`player_alias` is a stable public-style alias (never the child’s claim `display_name`).

### `summary` by `request_type`

| Type | Shape |
|------|--------|
| `onboarding_claim` | `{ "held_set_count": number, "game_titles": string[] }` — up to three distinct game titles among unpublished sets |
| `group_create` | `{ "group_name": string, "game_count": number }` from payload |
| `group_join` | `{ "community_name": string }` from `communities.name` |

| HTTP | Code | When |
|------|------|------|
| 401 | `unauthorized` | Missing/invalid/revoked `wsp_` |
| 400 | `validation_error` | Bad `status` |

## Approve — `POST /v1/parent/approvals/:requestId/approve`

Works in every `NODE_ENV`. Real gate: valid `wsp_`, row in parent household, pending status, and `canPublishForPlayer` before any approve side effects (same as groups).

| `request_type` | Side effects |
|----------------|--------------|
| `onboarding_claim` | When consent allows: status → `approved`; publishes held sets. Otherwise **403** and row stays `pending` |
| `group_create` | Creates private challenge; status → `approved` |
| `group_join` | Membership + invite `use_count` when invite still valid |

| HTTP | Code | When |
|------|------|------|
| 404 | `not_found` | Unknown id **or** another household’s id (no leak) |
| 409 | `conflict` | Not `pending` (replay after approve/deny) |
| 403 | `parent_consent_required` | `onboarding_claim`, `group_create`, or `group_join` blocked by consent (no state change) |
| 410 | `invite_expired` | `group_join` invite no longer redeemable (row stays `pending`) |

**200** body varies by type (`status`, optional `community_id`, `sets_published`, etc.).

## Deny — `POST /v1/parent/approvals/:requestId/deny`

Sets `status = denied`, `resolved_at = now()`, no membership/community/publish side effects.

| HTTP | Code | When |
|------|------|------|
| 404 | `not_found` | Unknown id or other household |
| 409 | `conflict` | Not `pending` |

**200:** `{ "id", "status": "denied", "request_type" }`.

## Idempotency

Approve/deny are **not** on the header idempotency allowlist. Re-approving or re-denying a settled row returns **409** `conflict`.

## `group_join` invite refresh

When an under-13 player redeems again for the same community with a **new** valid invite, an existing pending row is reused and `payload.invite_id` is updated so approve uses the fresh invite.
