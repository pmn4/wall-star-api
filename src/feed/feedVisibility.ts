import type { Pool } from "pg";

import { playerPassesPublishGateSql } from "../../internal/privacy/canPublishForPlayer.js";

/** SQL fragment: feed_events joined to posted sets with leaderboard privacy eligibility. */
export function publicFeedEventFromSql(): string {
  return `
  FROM feed_events fe
  JOIN set_records sr ON sr.id = fe.set_record_id
  JOIN game_sessions gs ON gs.id = sr.game_session_id
  JOIN player_profiles pp ON pp.id = fe.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE fe.set_record_id IS NOT NULL
    AND fe.event_type = 'set_posted'
    AND sr.published_to_leaderboard = true
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND ${playerPassesPublishGateSql()}`;
}

export async function isFeedEventPubliclyVisible(pool: Pool, feedEventId: string): Promise<boolean> {
  const res = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok ${publicFeedEventFromSql()} AND fe.id = $1::uuid LIMIT 1`,
    [feedEventId],
  );
  return (res.rowCount ?? 0) > 0;
}