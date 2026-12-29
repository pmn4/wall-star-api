# Feed events and reactions

## Writing events

- One `set_posted` row per posted set (`feed_events.set_record_id` unique).
- Created when `POST /v1/sets` finishes with `publish_status: posted`, and when a parent approve publishes held sets.
- Held and rejected sets never get a row. Replayed `client_set_id` uploads do not insert again.

## Reading `GET /v1/feed`

Public, no auth. Query: `limit`, `offset` (same caps as leaderboard), optional `game_id` or `community_id` (not both).

Only posted sets from players who pass leaderboard visibility (household opt-in + `show_on_leaderboard`). Response uses `leaderboard_display_name` only.

## `POST /v1/feed/:eventId/reactions`

Bearer device token required. Body: `{ "reaction_key": "<taunt id>" }` only — no extra fields, no free text.

**Semantics:** one row per `(feed_event, reactor player, reaction_key)`; repeating the same key upserts in place. Response includes `reaction_counts` for every key on that event.

**Idempotency:** allowlisted with `Idempotency-Key`; handler must be safe if a stale takeover runs it twice (upsert).

## Canned `reaction_key` values

From `taunt_catalog` seed:

| `reaction_key` | Label |
|----------------|-------|
| `taunt_nice_hands` | Nice hands! |
| `taunt_wall_warrior` | Wall warrior! |
| `taunt_keep_going` | Keep going! |