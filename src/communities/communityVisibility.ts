import type { Pool } from "pg";

import {
  isServedAsStoredGeneratedAlias,
  resolveFallbackDisplayNameMapForGame,
  resolveLeaderboardDisplayName,
  type LeaderboardAliasRowInput,
} from "../games/leaderboardAlias.js";

/**
 * Visible squad members use the same privacy bar as leaderboards:
 * published sets on a community-linked game, household opt-in, player show flag.
 */
export const VISIBLE_COMMUNITY_MEMBER_SQL = `
  SELECT cm.player_profile_id
  FROM community_memberships cm
  JOIN player_profiles pp ON pp.id = cm.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE cm.community_id = $1::uuid
    AND cm.left_at IS NULL
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND EXISTS (
      SELECT 1
      FROM set_records sr
      JOIN game_sessions gs ON gs.id = sr.game_session_id
      JOIN community_games cg ON cg.game_id = gs.game_id AND cg.community_id = cm.community_id
      WHERE gs.player_profile_id = cm.player_profile_id
        AND sr.published_to_leaderboard = true
    )
`;

export type CommunityLeaderRow = {
  leaderboard_display_name: string;
  rep_count: number;
};

export type CommunityMemberNameRow = {
  leaderboard_display_name: string;
};

async function primaryCommunityGameId(pool: Pool, communityId: string): Promise<string | null> {
  const res = await pool.query<{ game_id: string }>(
    `SELECT game_id::text FROM community_games
     WHERE community_id = $1::uuid
     ORDER BY game_id ASC
     LIMIT 1`,
    [communityId],
  );
  return res.rows[0]?.game_id ?? null;
}

async function resolveDisplayNamesForPlayers(
  pool: Pool,
  gameId: string,
  playerIds: string[],
): Promise<Map<string, string>> {
  if (playerIds.length === 0) {
    return new Map();
  }
  const aliasRows = await pool.query<{
    player_profile_id: string;
    stored_display_name: string | null;
    stored_source: string | null;
  }>(
    `SELECT player_profile_id::text, display_name AS stored_display_name, source AS stored_source
     FROM player_game_leaderboard_names
     WHERE game_id = $1::uuid AND player_profile_id = ANY($2::uuid[])`,
    [gameId, playerIds],
  );
  const byPlayer = new Map(
    aliasRows.rows.map((row) => [
      row.player_profile_id,
      { stored: row.stored_display_name, source: row.stored_source },
    ]),
  );

  const fallbackIds = playerIds.filter((playerId) => {
    const stored = byPlayer.get(playerId);
    return !isServedAsStoredGeneratedAlias({
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    });
  });
  const fallbackMap = await resolveFallbackDisplayNameMapForGame(pool, gameId, fallbackIds);

  const result = new Map<string, string>();
  for (const playerId of playerIds) {
    const stored = byPlayer.get(playerId);
    const input: LeaderboardAliasRowInput = {
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    };
    if (isServedAsStoredGeneratedAlias(input)) {
      result.set(playerId, stored!.stored!.trim());
      continue;
    }
    const fallback = fallbackMap.get(playerId);
    if (fallback) {
      result.set(playerId, fallback);
      continue;
    }
    result.set(
      playerId,
      resolveLeaderboardDisplayName(playerId, gameId, stored?.stored, stored?.source),
    );
  }
  return result;
}

export async function countVisibleCommunityMembers(pool: Pool, communityId: string): Promise<number> {
  const result = await pool.query<{ total: string }>(
    `WITH visible AS (${VISIBLE_COMMUNITY_MEMBER_SQL})
     SELECT COUNT(*)::text AS total FROM visible`,
    [communityId],
  );
  return Number(result.rows[0]?.total ?? "0");
}

export async function loadVisibleCommunityMemberNames(
  pool: Pool,
  communityId: string,
): Promise<CommunityMemberNameRow[]> {
  const gameId = await primaryCommunityGameId(pool, communityId);
  if (!gameId) {
    return [];
  }
  const members = await pool.query<{ player_profile_id: string }>(
    `WITH visible AS (${VISIBLE_COMMUNITY_MEMBER_SQL})
     SELECT player_profile_id::text FROM visible
     ORDER BY player_profile_id ASC`,
    [communityId],
  );
  const playerIds = members.rows.map((row) => row.player_profile_id);
  const namesByPlayer = await resolveDisplayNamesForPlayers(pool, gameId, playerIds);
  return playerIds
    .map((playerId) => namesByPlayer.get(playerId))
    .filter((name): name is string => !!name)
    .sort((a, b) => a.localeCompare(b))
    .map((leaderboard_display_name) => ({ leaderboard_display_name }));
}

export async function loadCommunityCurrentLeader(
  pool: Pool,
  communityId: string,
): Promise<CommunityLeaderRow | null> {
  const gameId = await primaryCommunityGameId(pool, communityId);
  if (!gameId) {
    return null;
  }

  const leader = await pool.query<{
    player_profile_id: string;
    rep_count: number;
    stored_display_name: string | null;
    stored_source: string | null;
  }>(
    `WITH visible AS (${VISIBLE_COMMUNITY_MEMBER_SQL}),
     player_best AS (
       SELECT DISTINCT ON (gs.player_profile_id)
              gs.player_profile_id,
              sr.rep_count,
              sr.uploaded_at
       FROM visible v
       JOIN game_sessions gs ON gs.player_profile_id = v.player_profile_id
       JOIN set_records sr ON sr.game_session_id = gs.id
       JOIN community_games cg ON cg.game_id = gs.game_id AND cg.community_id = $1::uuid
       WHERE sr.published_to_leaderboard = true
       ORDER BY gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC
     ),
     ranked AS (
       SELECT pb.player_profile_id,
              pb.rep_count,
              ROW_NUMBER() OVER (
                ORDER BY pb.rep_count DESC, pb.uploaded_at ASC, pb.player_profile_id ASC
              )::int AS rank
       FROM player_best pb
     )
     SELECT r.player_profile_id::text, r.rep_count,
            pgl.display_name AS stored_display_name, pgl.source AS stored_source
     FROM ranked r
     LEFT JOIN player_game_leaderboard_names pgl
       ON pgl.player_profile_id = r.player_profile_id AND pgl.game_id = $2::uuid
     WHERE r.rank = 1`,
    [communityId, gameId],
  );
  const row = leader.rows[0];
  if (!row) {
    return null;
  }

  const names = await resolveDisplayNamesForPlayers(pool, gameId, [row.player_profile_id]);
  const leaderboard_display_name = names.get(row.player_profile_id);
  if (!leaderboard_display_name) {
    return null;
  }
  return { leaderboard_display_name, rep_count: row.rep_count };
}