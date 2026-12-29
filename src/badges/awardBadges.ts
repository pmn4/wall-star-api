import type { FastifyBaseLogger } from "fastify";
import type { Pool, PoolClient } from "pg";

import type { EarnedBadgePayload } from "./types.js";
import { loadEarnedBadgePayload } from "./playerBadgesQuery.js";

type DbExecutor = Pool | PoolClient;

type PostedSetRow = {
  id: string;
  rep_count: number;
  duration_seconds: number;
  game_id: string;
  published_to_leaderboard: boolean;
};

const BADGE_FIRST_SET = "badge_first_set";
const BADGE_SIXTY_SECOND = "badge_sixty_second_club";
const BADGE_REP_25 = "badge_rep_25";

async function loadPostedSet(executor: DbExecutor, setRecordId: string): Promise<PostedSetRow | null> {
  const result = await executor.query<PostedSetRow>(
    `SELECT sr.id::text,
            sr.rep_count,
            sr.duration_seconds,
            gs.game_id::text,
            sr.published_to_leaderboard
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE sr.id = $1::uuid
     LIMIT 1`,
    [setRecordId],
  );
  return result.rows[0] ?? null;
}

/** Idempotent insert; returns badge id when this call earned it. */
async function tryInsertPlayerBadge(
  executor: DbExecutor,
  playerProfileId: string,
  badgeId: string,
): Promise<boolean> {
  const inserted = await executor.query<{ badge_id: string }>(
    `INSERT INTO player_badges (player_profile_id, badge_id)
     VALUES ($1::uuid, $2)
     ON CONFLICT (player_profile_id, badge_id) DO NOTHING
     RETURNING badge_id`,
    [playerProfileId, badgeId],
  );
  return (inserted.rowCount ?? 0) > 0;
}

async function isFirstPostedSet(
  executor: DbExecutor,
  playerProfileId: string,
): Promise<boolean> {
  const result = await executor.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.player_profile_id = $1::uuid
       AND sr.published_to_leaderboard = true`,
    [playerProfileId],
  );
  return Number(result.rows[0]?.count ?? "0") === 1;
}

async function gameLinksBadge(executor: DbExecutor, gameId: string, badgeId: string): Promise<boolean> {
  const result = await executor.query(
    `SELECT 1 FROM game_badges WHERE game_id = $1::uuid AND badge_id = $2 LIMIT 1`,
    [gameId, badgeId],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Evaluate badge rules for one published set. Safe to call on retries; duplicates are skipped.
 * ~Nas (probably): "One time earn the crown — replay the track, no new trophy sound."
 */
export async function awardBadgesForPostedSet(
  executor: DbExecutor,
  playerProfileId: string,
  setRecordId: string,
  log?: FastifyBaseLogger,
): Promise<EarnedBadgePayload[]> {
  try {
    const setRow = await loadPostedSet(executor, setRecordId);
    if (!setRow?.published_to_leaderboard) {
      return [];
    }

    const candidates: string[] = [];

    if (await isFirstPostedSet(executor, playerProfileId)) {
      candidates.push(BADGE_FIRST_SET);
    }

    if (setRow.rep_count >= 25) {
      candidates.push(BADGE_REP_25);
    }

    if (
      setRow.duration_seconds >= 60 &&
      (await gameLinksBadge(executor, setRow.game_id, BADGE_SIXTY_SECOND))
    ) {
      candidates.push(BADGE_SIXTY_SECOND);
    }

    const earned: EarnedBadgePayload[] = [];
    for (const badgeId of candidates) {
      const inserted = await tryInsertPlayerBadge(executor, playerProfileId, badgeId);
      if (inserted) {
        const payload = await loadEarnedBadgePayload(executor, playerProfileId, badgeId);
        if (payload) {
          earned.push(payload);
        }
      }
    }
    return earned;
  } catch (err) {
    log?.error({ err, playerProfileId, setRecordId }, "badge award failed");
    return [];
  }
}