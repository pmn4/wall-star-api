# Player private routines

## Product spec (locked)

- **Routine:** trimmed `name` 1–30 chars; 1–12 ordered sets.
- **Set:** `hand` ∈ `right | left | alternating | switch`; `style` ∈ `standard | quick_sticks | btb | backhand_grip | switch_in_air | on_the_run` (default `standard`, player label only); **goal** exactly one of:
  - `for_time`: `reps` 5–100, step 5 → result records `elapsed_ms` (lower is better).
  - `max_reps`: `duration_seconds` ∈ 30, 60, 90, 120, 180, 300 → result records `reps` (higher is better).
  - `streak`: `target` 5–50, step 5 → result records `longest_streak` (higher is better). API ships streak even though iOS hides it for now.
- **Privacy:** routines, runs, and bests are visible only to the owning player (`wst_` token). Other players get **404** (not 403). Names never appear on public/community surfaces.
- **System routines:** rows with `routines.owner_player_profile_id IS NULL` and `routine_phases` (bootstrap catalog). Unchanged by this feature.

## Edit vs historical results

`PUT /v1/routines/:id` **soft-retires** current `routine_sets` rows (`retired_at = now()`), then inserts fresh rows for the new definition. Past `routine_set_results` keep their original `routine_set_id`, so personal bests and run history stay addressable after edits. `GET .../bests` includes bests for retired sets that still have results, plus current active sets.

## Idempotency

`POST /v1/routines/:id/runs` uses **`client_run_id`** uniqueness per player (same pattern as `POST /v1/sets` + `client_set_id`). It is **not** on the header `Idempotency-Key` allowlist.

Reusing the same `client_run_id` on the same routine with a **different** payload returns the original run (**200**, `idempotent: true`) and ignores the new payload.

## Personal bests

- **Per set:** `for_time` → min `elapsed_ms`; `max_reps` → max `reps`; `streak` → max `longest_streak` (completed results only).
- **Per routine:** min `total_elapsed_ms` among runs where every set result is `completed: true` and `completed_at` is set. `total_elapsed_ms` is computed server-side (sum of `elapsed_ms` on completed for_time segments when present, else wall clock).
