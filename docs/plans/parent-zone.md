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
| GET/PATCH | `/v1/parent/settings` | **Implemented** — household `leaderboard_opt_in` + per-player `show_on_leaderboard` (`docs/notes/parent-settings.md`) |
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

## Known MVP risks (accepted by owner)

**Decisions (owner):**

- Use **Apple Declared Age Range** now (`age_source` on `player_profiles` records how age was signaled).
- Under-13 players get **online features at launch only with COPPA-verified parental consent**; there is **no local-only mode**.
- The **invite-only v0 exception** is **`ALLOW_UNVERIFIED_U13_CONSENT`** (default off; see below).

`consent_method` and `age_source` are stored so VPC vendors and age policy can change without schema churn.

- **Self-link / `unverified` consent:** A child can enter their own household link code and become their own “parent.” That path is **not** verifiable parental consent. It is gated behind `ALLOW_UNVERIFIED_U13_CONSENT` for invite-only v0 only (see below). Under-13 players still cannot appear publicly or publish sets unless the household passes `canPublishForPlayer` (verified VPC, or `unverified` while the flag is on). There is **no local-only mode** — under-13 online features at launch require COPPA-verified consent, except the explicit invite-only flag exception.
- **Age band:** `age_source` is stored (`self_declared`, `apple_declared`, `apple_confirmed`) but the server does not yet verify Apple signals; under-13 gating still follows `playerRequiresParentHold`. Product intent is to lean on **Declared Age Range** and real VPC before broad launch.

## v0 invite-only exception

- **Flag:** `ALLOW_UNVERIFIED_U13_CONSENT` — defaults **off**; only the exact string `true` enables it. When on, self-link routes work and `unverified` consent satisfies the under-13 publish gate (`legacy_stub_unverified` never does).
- **Accepted risk:** Owner accepted this for **invite-only friends** v0, not for App Store / open sign-up.
- **Before App Store release, public TestFlight, or open sign-up:** the flag **must** be off; every household still on `consent_method = 'unverified'` must re-verify through the chosen COPPA VPC vendor; audit with the SQL in `docs/notes/parent-auth.md`.


## Consent method: email plus / text plus (owner decision, Dec 29)

Wall Star implements **email plus** (`consent_method = email_plus`) and **text plus** (`text_plus`) as the production verifiable parental consent paths. The parent confirms from **their own** email or phone (not the child’s). A short code and/or link is delivered to that destination; after confirm, a delayed follow-up (default 24h, `CONSENT_FOLLOWUP_DELAY`) carries a **revoke token**. Card charges, government ID, and KBA are **not** used for the under-13 publish gate.

### 16 CFR § 312.5(b)(2) — email plus rule text (eCFR)

From [16 CFR Part 312](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312), § 312.5(b)(2)(viii) states:

> (viii) Provided that, an operator that does not “disclose” (as defined by § 312.2) children's personal information, may use an email coupled with additional steps to provide assurances that the person providing the consent is the parent. Such additional steps include: Sending a confirmatory email to the parent following receipt of consent, or obtaining a postal address or telephone number from the parent and confirming the parent's consent by letter or telephone call. An operator that uses this method must provide notice that the parent can revoke any consent given in response to the earlier email.

(Text plus is parallel at § 312.5(b)(2)(ix) for text message plus follow-up.)

### Engineering position (not legal advice)

Under-13 **public** API payloads expose only a **generated allowlist alias** and numeric stats (reps, rank, reaction counts, timestamps, opaque feed/set/event ids). We believe that, together, this is not a **disclosure of children’s personal information** under the Rule’s “disclose” / § 312.2 definition for those surfaces — **counsel should confirm** that generated alias plus stats is not personal information under 16 CFR § 312.2, and that **text plus** qualifies the same way as email plus for this product.

### Adult signal

The parent app reports **18+** via Apple’s Declared Age Range (`adult_signal.source = apple_declared_age_range`, `age_range = 18+`). The API records this on `parent_consent_requests` as **client-reported**; the server cannot verify it.

### Delivery / providers

Real email and SMS require a provider (costs money). Engineering ships a **disabled** sender by default (`503 consent_delivery_unavailable` on start) and an in-memory sender for tests (`CONSENT_MESSAGE_SENDER=memory`). **Do not sign up** for ESP/SMS vendors in this repo without an explicit owner decision.

Stub / self-link `unverified` consent remains behind `ALLOW_UNVERIFIED_U13_CONSENT` for invite-only v0 only.

`POST /v1/parent/credentials/revoke` invalidates parent bearer tokens only; it does **not** change `parent_accounts.consent_method` or withdraw VPC.

## Private group display name (owner decision, Dec 30)

A linked parent may set a **recognizable display name** for their child that appears **only** on private group surfaces (community member lists and community-scoped leader stats), never on public leaderboard, feed, bootstrap, or invite resolve.

| Storage (`player_profiles`) | Semantics |
|-----------------------------|-----------|
| `private_group_name` | Parent-set string (max 20 chars); **deleted** when visibility is turned off or VPC is revoked |
| `private_group_name_source` | `parent` when a name is stored; cleared with the name |
| `private_group_name_visible` | Default **false**; independent of `show_display_name_publicly` / household `leaderboard_opt_in` |

**Write:** `PATCH /v1/parent/players/:playerProfileId/private-group-name` with `wsp_` auth (same guard as other `/v1/parent` routes). Device tokens get **403**. `private_group_name_visible: false` clears name + source in one update. Turning visibility back on requires a new `private_group_name` (or an existing stored name); otherwise **422**.

**Read:** Unauthenticated `GET /v1/communities` and `GET /v1/communities/:id` always resolve aliases. When the client sends a valid **`Authorization: Bearer wst_…`** and that player is an **active** `community_memberships` row for the community, member names and `current_leader.leaderboard_display_name` may show the parent-set name if visibility is on, consent passes `canPublishForPlayer`, and `private_group_name_source = parent`. Non-members never see it, even with a device token.

**Parent UX helper:** `GET /v1/parent/players/:playerProfileId/private-groups` lists communities (id + community `name`) where the name would actually appear to members — i.e. active membership, visibility on, parent-sourced name, and consent gate satisfied. A **private group** here means any community/team with an active membership row (not left).

**Revoke:** `POST /v1/parent/consent/revoke` sets `private_group_name_visible = false` and clears name/source for all players in the household, then busts lobby stats cache.

**Open legal question:** Counsel should confirm whether showing a parent-chosen name **inside** a membership-only community view is a Rule **disclosure** under email-plus / text-plus consent (compare to public alias-only payloads above).
