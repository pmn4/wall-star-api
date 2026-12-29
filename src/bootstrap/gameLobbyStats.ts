import type { Pool } from "pg";

import {
  countLeaderboardParticipants,
  rankPublishedLeaderboard,
} from "../games/leaderboardQuery.js";

export type GameLobbyLeader = {
  leaderboard_display_name: string;
  rep_count: number;
};

export type GameLobbyStats = {
  participant_count: number;
  current_leader: GameLobbyLeader | null;
};

/** Lobby stats for one game — same source of truth as GET /v1/games/:gameId/leaderboard. */
export async function loadLobbyStatsForGame(
  pool: Pool,
  gameId: string,
): Promise<GameLobbyStats> {
  const participant_count = await countLeaderboardParticipants(pool, gameId);
  if (participant_count === 0) {
    return { participant_count: 0, current_leader: null };
  }

  try {
    const { entries } = await rankPublishedLeaderboard(pool, gameId, { limit: 1, offset: 0 });
    const leader = entries[0];
    if (!leader) {
      return { participant_count, current_leader: null };
    }

    return {
      participant_count,
      current_leader: {
        leaderboard_display_name: leader.leaderboard_display_name,
        rep_count: leader.best_total_reps,
      },
    };
  } catch (error) {
    // Alias allocation must not take down the whole bootstrap response.
    console.warn({ err: error, gameId }, "bootstrap: leader resolution failed; omitting current_leader");
    return { participant_count, current_leader: null };
  }
}

/** Lobby stats for every published game (bootstrap catalog). */
export async function loadLobbyStatsByGameId(pool: Pool): Promise<Map<string, GameLobbyStats>> {
  const games = await pool.query<{ id: string }>(
    `SELECT id::text FROM games WHERE published = true`,
  );
  const map = new Map<string, GameLobbyStats>();
  await Promise.all(
    games.rows.map(async (row) => {
      map.set(row.id, await loadLobbyStatsForGame(pool, row.id));
    }),
  );
  return map;
}