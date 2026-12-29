# Parent Zone API plan

Parent auth and `/v1/parent/*` implementation. Grounded in `migrations/1735065600000_initial-schema.cjs`, `src/routes/onboarding.ts`, `parent.ts`, `v1.ts`, `internal/privacy/parentRouteGuard.ts`, `docs/notes/claim-auth.md`, `ROUTES.md`. Docs only; no contract change.

## 1. Parent sign-in and proof of parenthood

Claim creates `households`, `player_profiles`, `parent_settings`, and under-13 `parent_approval_requests` (`onboarding_claim`) but **no** `parent_accounts`. Parent API uses `Bearer parent:<parent_accounts.id>` (`parentRouteGuard.ts`); approve is real in `parent.ts` but `501` unless `NODE_ENV` is `development` or `test`.

| Option | Paid? | Notes |
|--------|-------|--------|
| Link code on child device | No | Exchange for `parent_accounts` + hashed bearer (**proposed** `parent_credentials`, like `device_credentials`). |
| Sign in with Apple | No/msg | `parent_accounts.apple_subject` exists; still need household bind once. |
| Email / SMS magic link | **Yes** | `email` column exists; ESP or carrier required. |

**Weakness (link code):** The code is shown on the **child’s** device. A child can enter it on a second device or browser, mint a `parent_accounts` row for their own `household_id`, and approve their own `onboarding_claim` or later flip visibility. That is not proof of parenthood; whether it satisfies verifiable parental consent is a **legal** question for Patrick, not engineering.

**Engineering path:** Link code + `parent_credentials` for binding; **decision 1** (Patrick’s explicit choice, not an engineering default) before production parent zone. Deprecate guessable `Bearer parent:<uuid>` (decision 10).

## 2. Mapping to tables and routes

| Concern | Tables | Today |
|---------|--------|--------|
| Onboarding gate | `parent_approval_requests`, `is_under_13` | Holds sets (`setStatus.ts`). **Approve is the only path that sets `set_records.published_to_leaderboard = true`** (`parent.ts`); it does not set `parent_settings` or `player_game_privacy`. Under decision 2A, a child can be “approved” but still invisible on leaderboard/feed until parent PATCH — iOS copy should say that. |
| Toggles | `parent_settings` | Inserted on claim; defaults: `leaderboard_opt_in` false, `taunts_enabled` false, `feed_visible_to_friends` true. |
| Visibility | `parent_settings`, `player_game_privacy` | Joined in `leaderboardQuery.ts`, feed, communities (`docs/notes/games-leaderboard.md`). No privacy row on claim. |
| Aliases | `player_game_leaderboard_names` | Allowlist rules in `docs/notes/games-leaderboard.md`. |
| Friends | `friend_approvals` | No pending queue, no routes. |

| Method | Path | Status |
|--------|------|--------|
| POST | `/v1/onboarding/claim` | Exists |
| POST | `/v1/parent/approvals/:id/approve` | Exists (env-gated) |
| POST | `/v1/parent/approvals/:id/deny` | Stub |
| GET | `/v1/parent/approvals` | Stub (+ guard) |
| GET/PATCH | `/v1/parent/settings` | Stub |
| — | `/v1/parent/session` | **New** |
| — | Child data export/delete | **New** (proposed; no route today) |

**Proposed migrations:** `parent_credentials`, `household_link_codes`, `audit_logs` writes on parent actions (table exists; admin reads only).

## 3. On device vs server

Video never uploads — no multipart media in `ROUTES.md`. `POST /v1/sets` stores reps, duration, `published_to_leaderboard`, and `metadata` counts only (`parseSetBody.ts`). **Device:** video, frames, pose streams, replay. **Server:** aggregates above, sessions, badges/feed after publish; `device_credentials.token_hash` at rest.

## 4. Decisions for Patrick

1. **Parent-proof strength / consent method** (mitigate link-code weakness): (a) Parent app **Sign in with Apple** plus an adult signal before sensitive actions — today the API only stores `apple_subject` (verifiable repeat login); Apple may expose age-range or Family Sharing role to the **client** per Apple’s current APIs — confirm with legal/product what counts as “adult” before relying on it. Risk: wrong if Apple signal is weak or optional. (b) **Hold period** after link: child device shows “parent linked”; approve and visibility PATCHs inactive until delay ends. Risk: child still linked fake parent but blast radius delayed. (c) **Out-of-band proof** (parent email domain, mailed code, in-person coach). Risk: cost/friction; stronger if enforced. (d) **Accept MVP risk** while decision 2 keeps all public visibility default-off — only valid as **Patrick’s explicit written acceptance**, not an engineering default. Risk: self-parent gate remains; public blast radius limited only if 2A holds. **Suggest presenting (d)+2A for Patrick’s sign-off on first ship;** add (b) or (a) before default-on visibility or teen-equivalent flows.

2. **Leaderboard visibility after onboarding approve** — (A) Keep `leaderboard_opt_in` and `show_on_leaderboard` false until PATCH. (B) Household opt-in on approve. (C) Both on approve. **Recommend A** (pairs with 1d).

3. **Aliases free text?** — (A) Allowlist only. (B) Parent-validated custom. (C) Child/parent `legacy` free text. **Recommend A;** B if parents need readable names (`docs/notes/games-leaderboard.md`).

4. **Age band trust** — `is_under_13` comes from claim `age_band` (`onboarding.ts`; omitted/blank → under-13 per `src/ageBand.ts`); declaring 13+ **still skips** `parent_approval_requests` entirely — nothing in (B) or (C) closes that bypass today. (A) Trust client declaration. (B) Under-13 default when omitted (already true). (C) Parent correction later with re-gate. **Recommend keep B + add C** before widening social features; separate product/legal call if 13+ self-declaration must be hardened.

5. **Onboarding deny** — (A) Denied → uploads stay `rejected` until approve. (B) Reclaim/resubmit flow. **Recommend A.**

6. **Multiple parents per household** — **Recommend yes** (schema already allows).

7. **`show_display_name_publicly`** — Defer until friend graph semantics defined (**recommend defer**).

8. **Parent recovery / unlink** — Lost parent device: (A) New link code from child app revokes old `parent_credentials`. (B) Apple-only re-auth if `apple_subject` set. Unlink: any parent in household can remove another vs all must consent. **Recommend (A)+(B);** unlink requires authenticated parent + **proposed** audit row; last parent cannot unlink without transfer.

9. **Parent review / delete child data** — (A) Export JSON of server-held rows per `player_profile_id`. (B) Delete household cascade (destructive). (C) Defer to support. **Recommend (A) then (B)** with confirmation + `audit_logs`; fits COPPA ask in `README.md`.

10. **Cutover** — Pending `onboarding_claim` at launch: (A) Still need real parent auth to approve. (B) One-time admin/script approve. Retire `Bearer parent:<uuid>`: set sunset date when `parent_credentials` ships; guard rejects raw UUID in production after. **Recommend (A);** publish retire date in release notes when step 2 of §5 merges.

## 5. PR sequence (small PRs)

1. This plan. 2. Link code + `parent_credentials` + session mint. 3. Production approve, list, deny (note: with 2A, approve ≠ public). 4. PATCH settings + privacy rows. 5. Friend approvals. 6. Apple parent login. 7. Export/delete + audit. 8. Stub auth sunset.