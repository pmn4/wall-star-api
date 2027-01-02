import type { Pool, PoolClient } from "pg";

import { playerPassesPublishGateSql } from "../../internal/privacy/canPublishForPlayer.js";
import { loadUnder13FlagsForPlayers, resolvePublicLeaderboardAlias } from "../../internal/privacy/under13PublicProjection.js";
import {
  isServedAsStoredGeneratedAlias,
  resolveFallbackDisplayNameMapForGame,
  resolveUniqueLeaderboardDisplayNames,
  type LeaderboardAliasRowInput,
} from "./leaderboardAlias.js";

type Db = Pool | PoolClient;

/** Integration tests: run between paging leaderboard rows and building fallback maps. */
export type LeaderboardRankTestBarrierContext = {
  gameId: string;
  pagePlayerIds: string[];
  pool: Pool;
};

let leaderboardRankTestBarrier: ((ctx: LeaderboardRankTestBarrierContext) => Promise<void>) | null =
  null;

export function armLeaderboardRankTestBarrierForTests(
  fn: (ctx: LeaderboardRankTestBarrierContext) => Promise<void>,
): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  leaderboardRankTestBarrier = fn;
}

export function clearLeaderboardRankTestBarrierForTests(): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  leaderboardRankTestBarrier = null;
}

/** Shared published-set ranking with household/player opt-in filters. */
export function eligiblePlayerBestSql(): string {
  return `
  SELECT DISTINCT ON (gs.player_profile_id)
         gs.player_profile_id,
         sr.rep_count AS best_total_reps,
         sr.uploaded_at AS achieved_at
  FROM set_records sr
  JOIN game_sessions gs ON gs.id = sr.game_session_id
  JOIN player_profiles pp ON pp.id = gs.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE gs.game_id = $1::uuid
    AND sr.published_to_leaderboard = true
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND ${playerPassesPublishGateSql()}
  ORDER BY gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC`;
}

/** Same eligibility filters, but all games in one scan (bootstrap batching). */
export function eligiblePlayerBestAllGamesSql(): string {
  return `
  SELECT DISTINCT ON (gs.game_id, gs.player_profile_id)
         gs.game_id,
         gs.player_profile_id,
         sr.rep_count AS best_total_reps,
         sr.uploaded_at AS achieved_at
  FROM set_records sr
  JOIN game_sessions gs ON gs.id = sr.game_session_id
  JOIN player_profiles pp ON pp.id = gs.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE sr.published_to_leaderboard = true
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND ${playerPassesPublishGateSql()}
  ORDER BY gs.game_id, gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC`;
}

export type RankedLeaderboardRow = {
  player_profile_id: string;
  rank: number;
  best_total_reps: number;
  leaderboard_display_name: string;
};

export async function listFallbackPlayerIdsForGame(db: Db, gameId: string): Promise<string[]> {
  const res = await db.query<{
    player_profile_id: string;
    stored_display_name: string | null;
    stored_source: string | null;
  }>(
    `WITH player_best AS (${eligiblePlayerBestSql()})
     SELECT pb.player_profile_id::text, pgl.display_name AS stored_display_name, pgl.source AS stored_source
     FROM player_best pb
     LEFT JOIN player_game_leaderboard_names pgl
       ON pgl.player_profile_id = pb.player_profile_id AND pgl.game_id = $1::uuid`,
    [gameId],
  );
  return res.rows
    .filter((row) =>
      !isServedAsStoredGeneratedAlias({
        playerProfileId: row.player_profile_id,
        storedName: row.stored_display_name,
        source: row.stored_source,
      }),
    )
    .map((row) => row.player_profile_id);
}

export async function countLeaderboardParticipants(pool: Pool, gameId: string): Promise<number> {
  const result = await pool.query<{ total: string }>(
    `WITH player_best AS (${eligiblePlayerBestSql()})
     SELECT COUNT(*)::text AS total FROM player_best`,
    [gameId],
  );
  return Number(result.rows[0]?.total ?? "0");
}

type RankedPageRow = {
  player_profile_id: string;
  best_total_reps: number;
  stored_display_name: string | null;
  stored_source: string | null;
  rank: number;
};

async function queryRankedLeaderboardPage(
  db: Db,
  gameId: string,
  limit: number,
  offset: number,
): Promise<RankedPageRow[]> {
  const rows = await db.query<RankedPageRow & { rank: number }>(
    `WITH player_best AS (${eligiblePlayerBestSql()}),
     ranked AS (
       SELECT
         pb.player_profile_id,
         pb.best_total_reps,
         pgl.display_name AS stored_display_name,
         pgl.source AS stored_source,
         ROW_NUMBER() OVER (
           ORDER BY pb.best_total_reps DESC, pb.achieved_at ASC, pb.player_profile_id ASC
         )::int AS rank
       FROM player_best pb
       LEFT JOIN player_game_leaderboard_names pgl
         ON pgl.player_profile_id = pb.player_profile_id
        AND pgl.game_id = $1::uuid
     )
     SELECT
       player_profile_id::text,
       best_total_reps,
       stored_display_name,
       stored_source,
       rank
     FROM ranked
     ORDER BY rank ASC
     LIMIT $2 OFFSET $3`,
    [gameId, limit, offset],
  );
  return rows.rows;
}

async function buildEntriesFromPageRows(
  db: Db,
  gameId: string,
  pageRows: RankedPageRow[],
  outerPool: Pool,
): Promise<RankedLeaderboardRow[]> {
  const playerIds = pageRows.map((row) => row.player_profile_id);

  if (process.env.NODE_ENV === "test" && leaderboardRankTestBarrier) {
    await leaderboardRankTestBarrier({ gameId, pagePlayerIds: playerIds, pool: outerPool });
  }

  const under13Players = await loadUnder13FlagsForPlayers(db, playerIds);

  const rowInputs: LeaderboardAliasRowInput[] = pageRows.map((row) => ({
    playerProfileId: row.player_profile_id,
    storedName: row.stored_display_name,
    source: row.stored_source,
  }));

  const teenInputs = rowInputs.filter((row) => !under13Players.has(row.playerProfileId));
  const pageNeedsFallback = teenInputs.some((row) => !isServedAsStoredGeneratedAlias(row));
  const fallbackDisplayNameByPlayerId = pageNeedsFallback
    ? await resolveFallbackDisplayNameMapForGame(
        db,
        gameId,
        await listFallbackPlayerIdsForGame(db, gameId),
      )
    : new Map<string, string>();

  const teenDisplayNames = resolveUniqueLeaderboardDisplayNames(
    teenInputs,
    fallbackDisplayNameByPlayerId,
    gameId,
  );
  const teenNameByPlayer = new Map<string, string>();
  teenInputs.forEach((row, index) => {
    teenNameByPlayer.set(row.playerProfileId, teenDisplayNames[index]!);
  });

  const entries: RankedLeaderboardRow[] = [];
  for (const row of pageRows) {
    const input: LeaderboardAliasRowInput = {
      playerProfileId: row.player_profile_id,
      storedName: row.stored_display_name,
      source: row.stored_source,
    };
    const isUnder13 = under13Players.has(row.player_profile_id);
    const leaderboard_display_name = isUnder13
      ? await resolvePublicLeaderboardAlias(db, row.player_profile_id, gameId, input, true)
      : teenNameByPlayer.get(row.player_profile_id)!;
    entries.push({
      player_profile_id: row.player_profile_id,
      rank: row.rank,
      best_total_reps: row.best_total_reps,
      leaderboard_display_name,
    });
  }

  return entries;
}

function isPostgresSerializationFailure(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "40001"
  );
}

async function rankPublishedLeaderboardOnce(
  pool: Pool,
  gameId: string,
  limit: number,
  offset: number,
): Promise<{ entries: RankedLeaderboardRow[] }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      const pageRows = await queryRankedLeaderboardPage(client, gameId, limit, offset);
      const entries = await buildEntriesFromPageRows(client, gameId, pageRows, pool);
      await client.query("COMMIT");
      return { entries };
    } catch (inner) {
      await client.query("ROLLBACK");
      throw inner;
    }
  } finally {
    client.release();
  }
}

export async function rankPublishedLeaderboard(
  pool: Pool,
  gameId: string,
  options: { limit: number; offset: number },
): Promise<{ entries: RankedLeaderboardRow[]; total: number }> {
  const { limit, offset } = options;
  const total = await countLeaderboardParticipants(pool, gameId);

  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { entries } = await rankPublishedLeaderboardOnce(pool, gameId, limit, offset);
      return { entries, total };
    } catch (err) {
      if (!isPostgresSerializationFailure(err) || attempt === maxAttempts - 1) {
        throw err;
      }
    }
  }
  throw new Error("rankPublishedLeaderboard exhausted retries");
}
