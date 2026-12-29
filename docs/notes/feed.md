# Feed events and reactions

## Writing events

- One `set_posted` row per posted set (`feed_events.set_record_id` unique).
- Created when `POST /v1/sets` finishes with `publish_status: posted`, and when a parent approve publishes held sets.
- Held and rejected sets never get a row. Replayed `client_set_id` uploads do not insert again; if the set row exists but the feed row is missing, replay backfills exactly one event via the same `ensureFeedEventForPostedSet` path.

## Reading `GET /v1/feed`

Public, no auth. Query: `limit`, `offset` (same caps as leaderboard), optional `game_id` or `community_id` (not both).

Only posted sets from players who pass leaderboard visibility (household opt-in + `show_on_leaderboard`). Response uses `leaderboard_display_name` only.

## `POST /v1/feed/:eventId/reactions`

Bearer device token required. Body: `{ "reaction_key": "<taunt id>" }` only — no extra fields (except ignored underscore-prefixed keys), no free text.

**Semantics:** one row per `(feed_event, reactor player, reaction_key)`; repeating the same key upserts in place. Response includes `reaction_counts` for every key on that event.

**Idempotency:** allowlisted with `Idempotency-Key`; handler must be safe if a stale takeover runs it twice (upsert).

## Canned `reaction_key` values

From `taunt_catalog` seed:

| `reaction_key` | Label |
|----------------|-------|
| `taunt_nice_hands` | Nice hands! |
| `taunt_wall_warrior` | Wall warrior! |
| `taunt_keep_going` | Keep going! |

## Migration `1735067500000` (rollback preflight)

Up does **not** require an empty `feed_reactions` table. Down recreates the old unique index on `(feed_event_id, reactor_player_profile_id)` and will fail if one player has more than one reaction key on the same event.

Before rolling back `1735067500000`, run read-only:

```sql
SELECT feed_event_id, reactor_player_profile_id, COUNT(*)::int AS row_count
FROM feed_reactions
GROUP BY feed_event_id, reactor_player_profile_id
HAVING COUNT(*) > 1;
```

Proceed with `down` only when that query returns no rows. Duplicate groups mean rollback would fail closed (no data loss) until reactions are reconciled.