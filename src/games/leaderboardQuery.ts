import type { Pool } from "pg";

import { playerPassesPublishGateSql } from "../../internal/privacy/canPublishForPlayer.js";
import { loadUnder13FlagsForPlayers, resolvePublicLeaderboardAlias } from "../../internal/privacy/under13PublicProjection.js";
import {
  isServedAsStoredGeneratedAlias,
  resolveFallbackDisplayNameMapForGame,
  resolveUniqueLeaderboardDisplayNames,
  type LeaderboardAliasRowInput,
} from "./leaderboardAlias.js";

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

export async function listFallbackPlayerIdsForGame(pool: Pool, gameId: string): Promise<string[]> {
  const res = await pool.query<{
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

export async function rankPublishedLeaderboard(
  pool: Pool,
  gameId: string,
  options: { limit: number; offset: number },
): Promise<{ entries: RankedLeaderboardRow[]; total: number }> {
  const { limit, offset } = options;
  const total = await countLeaderboardParticipants(pool, gameId);

  const rows = await pool.query<{
    player_profile_id: string;
    best_total_reps: number;
    stored_display_name: string | null;
    stored_source: string | null;
    rank: number;
  }>(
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

  const playerIds = rows.rows.map((row) => row.player_profile_id);
  const under13Players = await loadUnder13FlagsForPlayers(pool, playerIds);

  const rowInputs: LeaderboardAliasRowInput[] = rows.rows.map((row) => ({
    playerProfileId: row.player_profile_id,
    storedName: row.stored_display_name,
    source: row.stored_source,
  }));

  const teenInputs = rowInputs.filter((row) => !under13Players.has(row.playerProfileId));
  const pageNeedsFallback = teenInputs.some((row) => !isServedAsStoredGeneratedAlias(row));
  const teenFallbackIds = teenInputs
    .filter((row) => !isServedAsStoredGeneratedAlias(row))
    .map((row) => row.playerProfileId);
  const fallbackDisplayNameByPlayerId = pageNeedsFallback
    ? await resolveFallbackDisplayNameMapForGame(pool, gameId, teenFallbackIds)
    : new Map<string, string>();

  const teenDisplayNames = resolveUniqueLeaderboardDisplayNames(teenInputs, fallbackDisplayNameByPlayerId);
  const teenNameByPlayer = new Map<string, string>();
  teenInputs.forEach((row, index) => {
    teenNameByPlayer.set(row.playerProfileId, teenDisplayNames[index]!);
  });

  const entries: RankedLeaderboardRow[] = [];
  for (const row of rows.rows) {
    const input: LeaderboardAliasRowInput = {
      playerProfileId: row.player_profile_id,
      storedName: row.stored_display_name,
      source: row.stored_source,
    };
    const isUnder13 = under13Players.has(row.player_profile_id);
    const leaderboard_display_name = isUnder13
      ? await resolvePublicLeaderboardAlias(pool, row.player_profile_id, gameId, input, true)
      : teenNameByPlayer.get(row.player_profile_id)!;
    entries.push({
      player_profile_id: row.player_profile_id,
      rank: row.rank,
      best_total_reps: row.best_total_reps,
      leaderboard_display_name,
    });
  }

  return { entries, total };
}