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

## Verifiable parental consent options

**Choosing and signing up for a vendor is the owner’s decision.** Engineering does not contact vendors or spend on this plan.

### Launch recommendation: card or wallet charge with primary-account-holder notice (VPC)

| | |
|--|--|
| **Method** | Require a parent, in connection with a **transaction**, to use a credit card, debit card, or other online payment system that provides **notification of each discrete transaction to the primary account holder**, plus COPPA direct notice — see [16 CFR § 312.5(b)(2)(ii)](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312). |
| **Example vendor** | [PRIVO Verifiable Parental Consent](https://www.privo.com/verifiable-parental-consent) (FTC-approved COPPA Safe Harbor; lists VPC with ID proofing on the page fetched for this doc). |
| **Per-check cost** | **Unknown** for per-consent pricing — PRIVO states pricing is quote-based (“cost per user acquisition” or annual license); see [PRIVO help: What does it cost?](https://help.privo.com/knowledge/what-does-it-cost). PRIVO’s 2026 readiness blog cites broad **program** ranges ($10K–$50K+/year for startups/SMBs), not per-check: [2026 Readiness guide](https://www.privo.com/blog/2026-readiness). |
| **Setup effort** | Medium: API integration + COPPA notice copy + webhook/callback handler; no ID images or PAN storage in Wall Star — store only `consent_method`, `consent_verified_at`, and a vendor reference id when the VPC callback succeeds. |
| **Integration shape** | Hosted parent flow or redirect from PRIVO (or similar); server-to-server webhook on success → call `consentMethodForSuccessfulVerification` → write `payment_card_verified` + timestamp + vendor reference. |

### Self-run card-transaction check via Stripe

**(a) Flow**

1. Parent completes COPPA direct notice in the Wall Star parent experience.
2. Parent enters a card through [Stripe Checkout](https://docs.stripe.com/payments/checkout) or [Stripe Elements](https://docs.stripe.com/payments/accept-a-payment) (hosted UI or PCI-scoped Elements — Wall Star never stores PAN).
3. Server creates a small **PaymentIntent** charge (e.g. $0.50–$1.00), then refunds it after success.
4. On `payment_intent.succeeded` (and after refund is initiated), mark the household verified: `consent_method = payment_card_verified`, `consent_verified_at = now()`, store only the Stripe PaymentIntent or Charge id as the vendor reference. No card number, CVV, or full track data in Wall Star’s database.

**(b) Per-check cost (US card pricing, sources fetched 2026-12-30)**

Stripe’s US **Payments** pricing page states **2.9% + $0.30 per successful transaction for domestic cards** ([Stripe Pricing](https://stripe.com/pricing)).

Stripe’s pricing FAQ states that for cards and most other payment methods there is **no separate refund fee**, but **“The payment processing and currency conversion costs from the original transaction are not returned.”** ([Stripe Pricing](https://stripe.com/pricing)). The refunds documentation puts the same point differently: **“Stripe’s processing fees from the original transaction aren’t returned.”** ([Refund and cancel payments](https://docs.stripe.com/refunds)).

| Charge | Card fee (2.9% + $0.30) | Net fee if full refund (processing not returned) |
|--------|-------------------------|-----------------------------------------------------|
| $0.50 | $0.0145 + $0.30 = **$0.3145** | **~$0.31** per verification attempt |
| $1.00 | $0.029 + $0.30 = **$0.329** | **~$0.33** per verification attempt |

Whether the primary account holder receives a **discrete transaction notification** for a charge that is immediately refunded is **unknown** from the pages fetched here — depends on issuer and timing of refund/reversal. Stripe notes some refunds appear as **reversals** instead of separate credits ([Refund and cancel payments](https://docs.stripe.com/refunds)); issuer notice behavior is not specified on Stripe’s pricing or refund pages.

**(c) Build effort (rough)**

**Medium–high** vs a PRIVO hosted VPC: owner-owned Stripe account; `STRIPE_SECRET_KEY` (and publishable key for client); parent-facing payment UI; server route to create PaymentIntent; **webhook endpoint** with signature verification (`stripe.webhooks.constructEvent`); refund API call on success; persistence hook through `consentMethodForSuccessfulVerification` → update `parent_accounts`; tests with Stripe test cards and webhook fixtures. No PRIVO contract or per-program annual quote, but **ongoing per-attempt card fees** (~$0.31–$0.33 at $0.50–$1.00 with cited US pricing).

**(d) 16 CFR § 312.5(b)(2) — rule text and assessment**

From [16 CFR Part 312](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312), parental consent methods that satisfy § 312.5(b)(1) **include** (among others):

> **(ii)** Requiring a parent, **in connection with a transaction**, to use a credit card, debit card, or other online payment system that provides **notification of each discrete transaction to the primary account holder**;

(Quoted from § 312.5(b)(2)(ii) on the eCFR page fetched for this doc.)

**Assessment (engineering opinion only — legal judgment for Patrick and counsel):** A small charge that is **immediately refunded** might still be a “transaction,” but whether it satisfies “**in connection with a** transaction” in the sense Congress and the FTC intended, and whether the issuer’s notice to the **primary account holder** is adequate when the charge is reversed quickly, is **uncertain**. Self-run Stripe does not remove the need for COPPA direct notice content, retention limits, and a defensible record that the person paying is the parent. **Do not treat this subsection as legal clearance.**

**Stripe vs PRIVO (cost and effort only):** For invite-scale volume, **Stripe self-serve** is likely **lower cash cost per check** (~$0.31–$0.33 at cited rates) and **more control** over UX than PRIVO’s quote-based program pricing ([PRIVO help: What does it cost?](https://help.privo.com/knowledge/what-does-it-cost); [2026 Readiness guide](https://www.privo.com/blog/2026-readiness)). PRIVO may bundle **Safe Harbor** program benefits and hosted compliance workflows that Stripe does not provide. **Legal uncertainty** on refund-only micro-charges favors getting counsel’s view before production VPC.

### Why “email plus” does not fit Wall Star

Under the current COPPA Rule text, **email plus** (email or text message with confirmatory follow-up) is available only when the operator **does not “disclose”** children’s personal information as defined in § 312.2 — see [16 CFR § 312.5(b)(2)(viii)–(ix)](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312). Wall Star **public leaderboards and feed show scores and allowlisted aliases** tied to child players; that is not a no-disclosure, internal-only collection context. **Email plus is therefore not an acceptable VPC method here.**

*(The FTC’s “Complying with COPPA: Frequently Asked Questions” page at `https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions` returned HTTP 404 when checked for this doc; email-plus limitations above cite eCFR only.)*

Similarly ruled out for this product (public child-attributed social surfaces):

- **Email plus / sliding-scale “internal use” consent** for anything that ends up on leaderboard, feed, or squad member lists.
- **Stub / self-link `unverified` consent** for App Store or open sign-up (invite-only flag exception only).

### Other FTC-rule methods (evaluate with owner + counsel)

| Method | Example / notes | Per-check cost | Integration effort | Source |
|--------|-----------------|----------------|--------------------|--------|
| **Government ID + face match** | Rule text: photographic ID + facial match with trained personnel — [16 CFR § 312.5(b)(2)(vii)](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312). FTC staff approval letters for specific vendors were not cited here (Riyo PDF link returned HTTP 500 when fetched). | unknown | High (hosted capture; delete ID images at vendor) | eCFR § 312.5(b)(2)(vii) |
| **Knowledge-based authentication** | Enumerated in rule text — [16 CFR § 312.5(b)(2)(vi)](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312) | unknown | Medium | eCFR § 312.5(b)(2)(vi) |
| **Signed form (mail/fax/scan) or video conference** | Enumerated in rule text — [16 CFR § 312.5(b)(2)(i), (iv)](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312) | mail/ops cost | High friction | eCFR § 312.5(b)(2) |