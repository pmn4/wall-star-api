# Parent Zone API plan

Plan for real parent auth and `/v1/parent/*` implementation. Sources: `migrations/1735065600000_initial-schema.cjs`, `src/routes/onboarding.ts`, `src/routes/parent.ts`, `src/routes/v1.ts`, `internal/privacy/parentRouteGuard.ts`, `docs/notes/claim-auth.md`, `ROUTES.md`. This doc does not change API contracts.

## 1. Parent sign-in and proof of parenthood

**Today:** `POST /v1/onboarding/claim` creates `households`, `player_profiles`, `parent_settings`, and for under-13 players a `parent_approval_requests` row (`request_type = 'onboarding_claim'`, `status = pending`). It does **not** insert `parent_accounts`. Parent routes expect `Bearer parent:<parent_accounts.id>`; `requireParentPrincipal` loads `household_id` from that table. Tests insert `parent_accounts` manually. `POST /v1/parent/approvals/:requestId/approve` is implemented in `parent.ts` but returns `501` outside `development`/`test`.

**Requirement:** Replace the stub with credentials tied to the same `household_id` established at claim (or via `invites.household_id`).

| Option | Paid provider? | Fit |
|--------|----------------|-----|
| Claim-time link code on child device (**recommended**) | No | Child UI shows short-lived code; parent app exchanges it for `parent_accounts` + revocable bearer (pattern: `device_credentials` token_hash, migration `1735065900000_device-credentials.cjs`). |
| Sign in with Apple | No per message | `parent_accounts.apple_subject` + unique index exist; needs one-time household binding. |
| Passkey / WebAuthn | No | **Proposed** credential columns on `parent_accounts`; same binding problem. |
| Email magic link | **Yes** (email) | `parent_accounts.email` exists; needs **proposed** token store + ESP. |
| SMS OTP | **Yes** (SMS) | Not in schema. |

**Recommendation:** Household link code at under-13 claim + hashed parent bearer tokens (**proposed** `parent_credentials`). Sign in with Apple as re-login follow-up. Retire production use of guessable `Bearer parent:<uuid>` after cutover.

## 2. Mapping to tables and routes

| Feature | Table(s) | Server behavior today |
|---------|----------|----------------------|
| Onboarding gate | `parent_approval_requests`, `player_profiles.is_under_13` | Pending under-13 holds sets (`src/setStatus.ts`); approve flips `set_records.published_to_leaderboard`, feed, badges (`parent.ts`). |
| Household toggles | `parent_settings` | Row inserted on claim (`leaderboard_opt_in`, `taunts_enabled`, `feed_visible_to_friends` defaults from schema). No read/write API. |
| Leaderboard visibility | `parent_settings.leaderboard_opt_in`, `player_game_privacy.show_on_leaderboard` | Enforced in `leaderboardQuery.ts`, feed, communities (`docs/notes/games-leaderboard.md`). Privacy rows not auto-created on claim. |
| Display name policy | `player_game_privacy.show_display_name_publicly` | Column exists; not used in leaderboard SQL yet. |
| Public alias | `player_game_leaderboard_names` | Generated on set upload; allowlist rules in `docs/notes/games-leaderboard.md`. |
| Friends | `friend_approvals` | Approved pairs only; no pending state, no routes. |
| Other approvals | `parent_approval_requests` | Generic `request_type` + `payload`; only `onboarding_claim` wired. |

| Method | Path | Status |
|--------|------|--------|
| POST | `/v1/onboarding/claim` | Exists |
| POST | `/v1/parent/approvals/:requestId/approve` | Exists (env-gated) |
| POST | `/v1/parent/approvals/:requestId/deny` | Stub |
| GET | `/v1/parent/approvals` | Stub (+ parent guard) |
| GET/PATCH | `/v1/parent/settings` | Stub (+ guard on GET) |
| GET | `/v1/households/me` | Stub |
| POST | `/v1/households` | Stub |
| — | `/v1/parent/session` (exchange code → token) | **New** |
| — | `/v1/parent/players/:playerId/privacy` | **New** (proposed) |
| — | Friend / invite approvals | **New** (proposed `request_type` values + `friend_approvals`) |

**Additive migrations later (proposed):** `parent_credentials`, `household_link_codes`, optional pending-friend queue, `audit_logs` on parent actions (table exists, unused in approve path). Per-household taunt matrix if `taunts_enabled` is too coarse vs `taunt_catalog.parent_allowlist_default`.

## 3. What stays on the phone

No video or multipart upload routes exist. `POST /v1/sets` stores counts and summary fields only (`parseSetBody.ts`, `persistSetUpload.ts` metadata).

**Device-only:** workout video, raw frames, pose/keypoint streams, local replay buffers.

**Server:** `rep_count`, `duration_seconds`, `uploaded_at`, `published_to_leaderboard`, `metadata` (mode, handedness reps, drops/catches, `routine_title`, etc.), `game_sessions`, badges, feed after publish. Secrets: `device_credentials.token_hash` and optional `device_install_claims.claim_secret_hash` — never plaintext tokens at rest.

## 4. Decisions for Patrick

1. **Default leaderboard visibility for under-13 after parent approves onboarding** — (A) Keep schema defaults: `leaderboard_opt_in` and `show_on_leaderboard` false until parent PATCH. (B) Approve sets household opt-in true only. (C) Approve sets both true. **Recommend A.**

2. **May aliases be free text?** — (A) Server allowlist only (`src/games/leaderboardAliasWords.ts`). (B) Parent sets validated alias. (C) Free text from child/parent as `legacy`. **Recommend A** for players; **B** if parents need readable names. Pending product call per `docs/notes/games-leaderboard.md`.

3. **Parent auth MVP:** link-code only vs link-code + Apple in first ship? **Recommend** link-code first.

4. **Onboarding deny:** permanent hold vs reclaim flow? **Recommend** denied approval → `rejected` upload status until explicit approve.

5. **Multiple parents per household?** Schema allows many `parent_accounts` per `household_id`. **Recommend yes.**

6. **`show_display_name_publicly`:** implement when friends/feed expose more than alias, or defer? **Recommend** define before enabling friend graph.

## 5. Suggested PR sequence

1. This plan (docs only).  
2. Link code + `parent_credentials` + `POST /v1/parent/session`; expose code on under-13 claim.  
3. Production approve; GET approvals; POST deny.  
4. GET/PATCH `parent_settings`; create `player_game_privacy` on demand.  
5. Per-player privacy PATCH.  
6. Friend/invite approvals via `parent_approval_requests` + `friend_approvals`.  
7. Sign in with Apple (optional).  
8. Audit log on parent mutations.

Keep PRs small; flag iOS until endpoints are stable.