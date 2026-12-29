import type { Pool } from "pg";

import type { ParsedSetBody } from "./parseSetBody.js";

export type InsertedSetRow = {
  id: string;
  published_to_leaderboard: boolean;
  game_id: string;
  rep_count: number;
};

export type ExistingSetRow = {
  id: string;
  published_to_leaderboard: boolean;
  owner_player_id: string;
  game_id: string;
  rep_count: number;
};

export function isPgUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

export async function findExistingSetByClientId(
  pool: Pool,
  clientSetId: string,
): Promise<ExistingSetRow | null> {
  const existing = await pool.query<ExistingSetRow>(
    `SELECT sr.id::text,
            sr.published_to_leaderboard,
            sr.rep_count,
            gs.player_profile_id::text AS owner_player_id,
            gs.game_id::text
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE sr.client_set_id = $1::uuid
     LIMIT 1`,
    [clientSetId],
  );
  return existing.rows[0] ?? null;
}

export async function insertSetWithNewSession(
  pool: Pool,
  gameId: string,
  playerProfileId: string,
  body: ParsedSetBody,
  publishNow: boolean,
): Promise<InsertedSetRow> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const session = await client.query<{ id: string }>(
      `INSERT INTO game_sessions (game_id, player_profile_id)
       VALUES ($1::uuid, $2::uuid)
       RETURNING id::text`,
      [gameId, playerProfileId],
    );
    const sessionId = session.rows[0]?.id;
    if (!sessionId) {
      throw new Error("session insert returned no id");
    }

    const inserted = await client.query<{
      id: string;
      published_to_leaderboard: boolean;
      rep_count: number;
    }>(
      `INSERT INTO set_records (
         client_set_id, game_session_id, rep_count, duration_seconds,
         published_to_leaderboard, metadata
       ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb)
       RETURNING id::text, published_to_leaderboard, rep_count`,
      [
        body.clientSetId,
        sessionId,
        body.totalReps,
        body.durationSeconds,
        publishNow,
        JSON.stringify({
          mode: body.mode,
          right_reps: body.rightReps,
          left_reps: body.leftReps,
          fakes: body.fakes,
          catches: body.catches,
          drops: body.drops,
          routine_title: body.routineTitle,
          client_player_id: body.clientPlayerId,
          duration_client_provided: body.durationClientProvided,
        }),
      ],
    );

    await client.query("COMMIT");
    const setRow = inserted.rows[0];
    if (!setRow?.id) {
      throw new Error("set insert returned no id");
    }
    return {
      id: setRow.id,
      published_to_leaderboard: setRow.published_to_leaderboard,
      game_id: gameId,
      rep_count: setRow.rep_count,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}