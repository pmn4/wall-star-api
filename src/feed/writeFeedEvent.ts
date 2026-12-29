import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

export type PostedSetFeedPayload = {
  game_id: string;
  rep_count: number;
  client_set_id: string;
};

/**
 * Inserts one set_posted feed row per set; safe to call again after parent approve or idempotent replay.
 */
export async function ensureFeedEventForPostedSet(
  db: Db,
  playerProfileId: string,
  setRecordId: string,
  payload: PostedSetFeedPayload,
): Promise<string | null> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO feed_events (player_profile_id, event_type, payload, set_record_id)
     VALUES ($1::uuid, 'set_posted', $2::jsonb, $3::uuid)
     ON CONFLICT (set_record_id) WHERE set_record_id IS NOT NULL DO NOTHING
     RETURNING id::text`,
    [playerProfileId, JSON.stringify(payload), setRecordId],
  );
  if (inserted.rows[0]?.id) {
    return inserted.rows[0].id;
  }
  const existing = await db.query<{ id: string }>(
    `SELECT id::text FROM feed_events WHERE set_record_id = $1::uuid LIMIT 1`,
    [setRecordId],
  );
  return existing.rows[0]?.id ?? null;
}