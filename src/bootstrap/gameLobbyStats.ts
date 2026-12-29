import type { Pool } from "pg";

import { resolveLeaderboardDisplayName } from "../games/leaderboardAlias.js";
import {
  ELIGIBLE_PLAYER_BEST_ALL_GAMES_SQL,
  countLeaderboardParticipants,
  rankPublishedLeaderboard,
} from "../games/leaderboardQuery.js";
import {
  clearLobbyStatsCache as clearLobbyStatsCacheInner,
  lobbyStatsCacheEpochForRead,
  readCachedLobbyStatsByGameId,
  writeCachedLobbyStatsByGameId,
} from "./lobbyStatsCache.js";

export type GameLobbyLeader = {
  leaderboard_display_name: string;
  rep_count: number;
};

export type GameLobbyStats = {
  participant_count: number;
  current_leader: GameLobbyLeader | null;
};

/** Drop cached lobby stats and cancel any in-flight batch load (per-dyno). */
export function clearLobbyStatsCache(): void {
  clearLobbyStatsCacheInner();
  lobbyStatsLoadInFlight = null;
}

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

async function loadLobbyStatsByGameIdUncached(pool: Pool): Promise<Map<string, GameLobbyStats>> {
  const counts = await pool.query<{ game_id: string; participant_count: number }>(
    `WITH player_best AS (${ELIGIBLE_PLAYER_BEST_ALL_GAMES_SQL})
     SELECT game_id::text, COUNT(*)::int AS participant_count
     FROM player_best
     GROUP BY game_id`,
  );

  const leaders = await pool.query<{
    game_id: string;
    player_profile_id: string;
    best_total_reps: number;
    stored_display_name: string | null;
    stored_source: string | null;
  }>(
    `WITH player_best AS (${ELIGIBLE_PLAYER_BEST_ALL_GAMES_SQL}),
     ranked AS (
       SELECT
         pb.game_id,
         pb.player_profile_id,
         pb.best_total_reps,
         pgl.display_name AS stored_display_name,
         pgl.source AS stored_source,
         ROW_NUMBER() OVER (
           PARTITION BY pb.game_id
           ORDER BY pb.best_total_reps DESC, pb.achieved_at ASC, pb.player_profile_id ASC
         )::int AS rank
       FROM player_best pb
       LEFT JOIN player_game_leaderboard_names pgl
         ON pgl.player_profile_id = pb.player_profile_id
        AND pgl.game_id = pb.game_id
     )
     SELECT game_id::text, player_profile_id::text, best_total_reps, stored_display_name, stored_source
     FROM ranked
     WHERE rank = 1`,
  );

  const map = new Map<string, GameLobbyStats>();
  for (const row of counts.rows) {
    map.set(row.game_id, {
      participant_count: row.participant_count,
      current_leader: null,
    });
  }

  for (const row of leaders.rows) {
    const prior = map.get(row.game_id) ?? { participant_count: 0, current_leader: null };
    try {
      const leaderboard_display_name = resolveLeaderboardDisplayName(
        row.player_profile_id,
        row.game_id,
        row.stored_display_name,
        row.stored_source,
      );
      map.set(row.game_id, {
        participant_count: prior.participant_count,
        current_leader: {
          leaderboard_display_name,
          rep_count: row.best_total_reps,
        },
      });
    } catch (error) {
      console.warn({ err: error, gameId: row.game_id }, "bootstrap: leader resolution failed; omitting current_leader");
      map.set(row.game_id, {
        participant_count: prior.participant_count,
        current_leader: null,
      });
    }
  }

  return map;
}

let lobbyStatsLoadInFlight: Promise<Map<string, GameLobbyStats>> | null = null;

/** Integration tests only: pause batched load before writing cache (after SQL returns). */
let lobbyCacheWriteHold: Promise<void> | null = null;
let releaseLobbyCacheWriteHold: (() => void) | null = null;

export function armLobbyCacheWriteHoldForTests(): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  lobbyCacheWriteHold = new Promise<void>((resolve) => {
    releaseLobbyCacheWriteHold = resolve;
  });
}

export function releaseLobbyCacheWriteHoldForTests(): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  releaseLobbyCacheWriteHold?.();
  lobbyCacheWriteHold = null;
  releaseLobbyCacheWriteHold = null;
}

/** Lobby stats for every published game (bootstrap catalog). Uses batched SQL + short TTL cache. */
export async function loadLobbyStatsByGameId(pool: Pool): Promise<Map<string, GameLobbyStats>> {
  const cached = readCachedLobbyStatsByGameId();
  if (cached) {
    return cached;
  }

  const epochAtStart = lobbyStatsCacheEpochForRead();
  if (!lobbyStatsLoadInFlight) {
    const loadPromise = loadLobbyStatsByGameIdUncached(pool);
    lobbyStatsLoadInFlight = loadPromise;
    void loadPromise.finally(() => {
      if (lobbyStatsLoadInFlight === loadPromise) {
        lobbyStatsLoadInFlight = null;
      }
    });
  }

  const fresh = await lobbyStatsLoadInFlight;
  if (process.env.NODE_ENV === "test" && lobbyCacheWriteHold) {
    await lobbyCacheWriteHold;
  }
  writeCachedLobbyStatsByGameId(fresh, epochAtStart);
  return fresh;
}