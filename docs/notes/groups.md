# Private challenge and team groups

## Model

- `communities.kind`: `standard` (seed squads), `challenge` (player-owned private group), `team` (coach-owned private group).
- `communities.visibility`: `public` (default, unchanged behavior) or `private` (invite-only join).
- Challenge owner: `owner_player_profile_id` + membership `role=owner`.
- Team coach: `coach_parent_account_id` (no player membership required); coach creates invites with `wsp_`.

## Create

- **Challenge (`wst_`):** `POST /v1/communities` with `{ kind: "challenge", name, game_ids: [>=1 published id/slug] }`. Name uses `validatePrivateGroupName`. Under-13 → `202` `pending_parent_approval` (no row until parent approves). Else `201` `{ community: { id, kind, name, visibility: "private", role: "owner" } }`.
- **Team (`wsp_` only):** Same body with `kind: "team"`. Requires confirmed parent consent request with Apple Declared Age Range `18+` on the parent account (`403` `adult_signal_required` if missing). `201` with `role: "coach"`.

## Invites and redeem

- **Create invite:** `POST /v1/communities/:id/invites` by owner or coach. `purpose=community`, default `max_uses=100`, `expires_at` +30 days. Response includes `url` built from `COMMUNITY_INVITE_URL_BASE` (default `https://wallstar.app/invite`).
- **Redeem:** `POST /v1/invites/redeem` `{ code }` with `wst_`. Household codes stay on `POST /v1/onboarding/claim` only (`purpose=household`). A `purpose=community` code on claim returns **400** `invite_wrong_purpose` and must use redeem instead.
- **List:** `GET /v1/invites` returns `purpose=household` rows only.
- Under-13 redeem → `202` `{ status: "pending_parent_approval", approval_request_id, community_id }` (repeat redeem while pending returns the same shape); else `200` `{ community_id, status: "member" }`. Already member → `200` idempotent. Expired / inviter ineligible / exhausted → `410` `invite_expired`.

## Parent approval

- `request_type`: `group_create`, `group_join`. **`GET /v1/parent/approvals`** (`wsp_`) lists household rows; approve creates community or membership; deny sets `status=denied` with no side effects. Consent re-checked at approve via `canPublishForPlayer`. See `docs/notes/parent-approvals.md`.
- **`group_join` approve:** Re-locks the invite, re-checks expiry/max uses and inviter eligibility. On failure returns **410** `invite_expired`; the approval row stays **`pending`** (no membership). `use_count` increments only when under `max_uses`.
- **Visibility:** `GET /v1/communities?mine=true` returns `{ communities, requests }` for all active memberships (including seed `standard` squads), not only private `challenge`/`team`; `GET /v1/approval-requests/:id` returns `{ approval_request_id, status }` for the caller only.

## Privacy and revoke

- Private groups are omitted from anonymous list/detail unless the viewer is an active member.
- `POST /v1/parent/consent/revoke` sets `left_at` on all under-13 memberships in private `challenge`/`team` groups for that household (same transaction lock order as other revoke side effects).

## Owner rename and delete (`wst_`, challenge groups)

- **`PATCH /v1/communities/:id`** with `{ name }` — same `validatePrivateGroupName` rules as create. **200** returns the same `{ community }` shape as `GET` detail. **403** when the caller is a member but not the player owner (`owner_player_profile_id` + membership `role=owner`); **404** when the group is unknown, soft-deleted, or not visible. Seeded `standard` squads and coach `team` groups (`coach_parent_account_id` only, no `owner_player_profile_id`) return **403**.
- **`DELETE /v1/communities/:id`** — same player-owner rules as PATCH; **204** soft-deletes (`communities.deleted_at`), sets `left_at` on active memberships, expires community invites, and **denies** pending `group_join` approvals. Second delete **404**. Deleted groups are omitted from list/detail/mine/bootstrap; community invites return the same **404** body as an unknown code on resolve/redeem/retry (not **410** expired).
- **`PATCH` after soft-delete:** rename `UPDATE` is guarded by `deleted_at IS NULL`; a race with delete returns **404** (not a silent no-op).
- **Lock order:** redeem and `group_join` approve take `SELECT … FROM communities … FOR SHARE` (active row only) before locking invite / approval rows, matching delete’s `FOR UPDATE` on `communities` and avoiding cross-txn deadlocks.
- Migration: `1735069200000_communities-deleted-at.cjs` adds nullable `deleted_at`.

## Follow-ups

- Owner transfer before leave when a coach/owner wants to hand off without deleting history.
- Parent (`wsp_`) read path for coach-owned teams (`GET` detail / `?mine=true`) when the coach UI needs it.
- Rolling back migration `1735068100000` drops `visibility`; private groups would appear in public catalog until code is redeployed — only relevant for manual DB rollback.
- Rolling back migration `1735069200000` drops `deleted_at`; soft-deleted groups become visible/joinable again while memberships stay ended — manual DB rollback only.
