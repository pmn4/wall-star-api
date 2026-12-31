# Parent household settings (`GET` / `PATCH /v1/parent/settings`)

## Auth

Same guard as other `/v1/parent/*` routes: `Authorization: Bearer wsp_…`. Kid device tokens receive **401** / **403** like private-group-name routes.

## `leaderboard_opt_in`

Household-level toggle stored on `parent_settings.leaderboard_opt_in` (default **false** at claim).

### `GET /v1/parent/settings`

**200:** `{ "leaderboard_opt_in": boolean }` for the authenticated parent’s household only. Missing `parent_settings` row is treated as **`leaderboard_opt_in: false`** (restrictive default); GET does not insert a row. No other `parent_settings` columns are exposed. **Never 404** for a valid parent household.

### `PATCH /v1/parent/settings`

**Body:** `{ "leaderboard_opt_in": boolean }` only. Unknown keys or non-boolean values → **400** `validation_error`.

**Transaction (single):**

1. `INSERT INTO parent_settings … ON CONFLICT DO NOTHING` then `SELECT … FROM parent_settings WHERE household_id = … FOR UPDATE` (creates a row when missing; serializes with consent revoke clearing the same row).
2. `SELECT id FROM player_profiles WHERE household_id = … FOR SHARE` — snapshot of players included in this PATCH (players inserted concurrently after this point are excluded until a later PATCH).
3. When opting in (`true`): under-13 check on **that locked snapshot** + `householdPassesUnder13PublishGate` on the **transaction client** (re-reads committed consent; no pre-`BEGIN` pool check).
4. `UPDATE parent_settings SET leaderboard_opt_in = $value WHERE household_id = …`
5. Upsert `player_game_privacy.show_on_leaderboard = $value` for **only** the locked player ids:
   - `INSERT … ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = EXCLUDED.show_on_leaderboard`
   - **Does not** read or write `show_display_name_publicly`.

**Does not** modify `set_records.published_to_leaderboard`. A set must already be parent-approved (`published_to_leaderboard = true`) before opt-in can surface it on `GET /v1/games/:gameId/leaderboard`. Held sets stay off public leaderboards even after opt-in.

**Under-13 consent:** Setting `leaderboard_opt_in: true` when any household player is under-13 and the household fails `householdPassesUnder13PublishGate` (same predicate as private-group-name / `canPublishForPlayer`) → **403** `parent_consent_required`. Setting `false` is always allowed.

**200:** Same shape as GET with the updated value.

### New players after opt-in

Claim / onboarding does **not** set `show_on_leaderboard` for new players. A player profile added to an already opted-in household remains hidden on leaderboards until the parent **PATCHes** `leaderboard_opt_in: true` again (which re-upserts all current household players).

## Consent revoke

`POST /v1/parent/consent/revoke` (existing transaction with private-group-name clearing) also sets `leaderboard_opt_in = false` and `show_on_leaderboard = false` for every player in the household via the same upsert/update path as PATCH false.

## Leaderboard eligibility (reminder)

Public game leaderboard rows require:

1. `set_records.published_to_leaderboard = true`
2. `parent_settings.leaderboard_opt_in = true`
3. `COALESCE(player_game_privacy.show_on_leaderboard, false) = true`
4. Under-13 publish gate when applicable (`docs/notes/games-leaderboard.md`)

## Header idempotency

Not on the `Idempotency-Key` allowlist (see `docs/notes/idempotency.md`). PATCH is a set-to-value and is safe to retry at the application layer.
