import type { Pool } from "pg";

import {
  buildFallbackDisplayNameMapForGame,
  fetchAllStoredGeneratedNamesForGames,
  isServedAsStoredGeneratedAlias,
  resolveLeaderboardDisplayName,
  type LeaderboardAliasRowInput,
} from "../games/leaderboardAlias.js";
import { loadUnder13FlagsForPlayers, resolvePublicLeaderboardAlias } from "../../internal/privacy/under13PublicProjection.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { resolveCommunityRef } from "../communities/resolveCommunity.js";
import { publicFeedEventFromSql } from "./feedVisibility.js";

export type FeedReactionCounts = Record<string, number>;

export type PublicFeedItem = {
  id: string;
  event_type: "set_posted";
  created_at: string;
  game_id: string;
  leaderboard_display_name: string;
  set: {
    rep_count: number;
  };
  reaction_counts: FeedReactionCounts;
};

type AliasStorageRow = {
  stored: string | null;
  source: string | null;
};

async function loadAliasRowsForPlayers(
  pool: Pool,
  gameId: string,
  playerIds: string[],
): Promise<Map<string, AliasStorageRow>> {
  const map = new Map<string, AliasStorageRow>();
  if (playerIds.length === 0) {
    return map;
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
  for (const row of aliasRows.rows) {
    map.set(row.player_profile_id, { stored: row.stored_display_name, source: row.stored_source });
  }
  return map;
}

function resolveDisplayNameForPlayer(
  gameId: string,
  playerId: string,
  aliasByPlayer: Map<string, AliasStorageRow>,
  fallbackMap: Map<string, string>,
): string {
  const stored = aliasByPlayer.get(playerId);
  const input: LeaderboardAliasRowInput = {
    playerProfileId: playerId,
    storedName: stored?.stored,
    source: stored?.source,
  };
  if (isServedAsStoredGeneratedAlias(input) && stored?.stored) {
    return stored.stored.trim();
  }
  const fallback = fallbackMap.get(playerId);
  if (fallback) {
    return fallback;
  }
  return resolveLeaderboardDisplayName(playerId, gameId, stored?.stored, stored?.source);
}

async function loadReactionCountsByEventId(
  pool: Pool,
  eventIds: string[],
): Promise<Map<string, FeedReactionCounts>> {
  const result = new Map<string, FeedReactionCounts>();
  if (eventIds.length === 0) {
    return result;
  }
  const counts = await pool.query<{
    feed_event_id: string;
    reaction_key: string;
    count: string;
  }>(
    `SELECT feed_event_id::text, reaction_key, COUNT(*)::text AS count
     FROM feed_reactions
     WHERE feed_event_id = ANY($1::uuid[])
     GROUP BY feed_event_id, reaction_key`,
    [eventIds],
  );
  for (const row of counts.rows) {
    const map = result.get(row.feed_event_id) ?? {};
    map[row.reaction_key] = Number(row.count);
    result.set(row.feed_event_id, map);
  }
  return result;
}

export async function listPublicFeed(
  pool: Pool,
  options: {
    gameId?: string;
    communityId?: string;
    limit: number;
    offset: number;
  },
): Promise<{ items: PublicFeedItem[]; total: number }> {
  const filters: string[] = [];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (options.gameId) {
    filters.push(`gs.game_id = $${paramIndex}::uuid`);
    params.push(options.gameId);
    paramIndex += 1;
  }
  if (options.communityId) {
    filters.push(
      `EXISTS (
         SELECT 1 FROM community_games cg
         WHERE cg.community_id = $${paramIndex}::uuid AND cg.game_id = gs.game_id
       )`,
    );
    params.push(options.communityId);
    paramIndex += 1;
  }

  const whereExtra = filters.length > 0 ? ` AND ${filters.join(" AND ")}` : "";

  const totalRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total ${publicFeedEventFromSql()}${whereExtra}`,
    params,
  );
  const total = Number(totalRes.rows[0]?.total ?? "0");

  const limitParam = paramIndex;
  const offsetParam = paramIndex + 1;
  const rows = await pool.query<{
    id: string;
    event_type: string;
    created_at: Date;
    game_id: string;
    player_profile_id: string;
    rep_count: number;
  }>(
    `SELECT fe.id::text, fe.event_type, fe.created_at, gs.game_id::text, fe.player_profile_id::text, sr.rep_count
     ${publicFeedEventFromSql()}${whereExtra}
     ORDER BY fe.created_at DESC, fe.id DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, options.limit, options.offset],
  );

  const eventIds = rows.rows.map((r) => r.id);
  const reactionCounts = await loadReactionCountsByEventId(pool, eventIds);

  const gameIds = [...new Set(rows.rows.map((r) => r.game_id))];
  const storedGeneratedByGame = await fetchAllStoredGeneratedNamesForGames(pool, gameIds);
  const allPlayerIds = [...new Set(rows.rows.map((r) => r.player_profile_id))];
  const under13Players = await loadUnder13FlagsForPlayers(pool, allPlayerIds);

  const items: PublicFeedItem[] = [];
  for (const row of rows.rows) {
    const playerIds = [row.player_profile_id];
    const aliasByPlayer = await loadAliasRowsForPlayers(pool, row.game_id, playerIds);
    const stored = aliasByPlayer.get(row.player_profile_id);
    const input: LeaderboardAliasRowInput = {
      playerProfileId: row.player_profile_id,
      storedName: stored?.stored,
      source: stored?.source,
    };
    const leaderboard_display_name = under13Players.has(row.player_profile_id)
      ? await resolvePublicLeaderboardAlias(pool, row.player_profile_id, row.game_id, input, true)
      : (() => {
          const fallbackIds = playerIds.filter((playerId) => {
            const alias = aliasByPlayer.get(playerId);
            return !isServedAsStoredGeneratedAlias({
              playerProfileId: playerId,
              storedName: alias?.stored,
              source: alias?.source,
            });
          });
          const fallbackMap = buildFallbackDisplayNameMapForGame(
            row.game_id,
            fallbackIds,
            storedGeneratedByGame.get(row.game_id) ?? new Set(),
          );
          return resolveDisplayNameForPlayer(row.game_id, row.player_profile_id, aliasByPlayer, fallbackMap);
        })();

    items.push({
      id: row.id,
      event_type: "set_posted",
      created_at: row.created_at.toISOString(),
      game_id: row.game_id,
      leaderboard_display_name,
      set: { rep_count: row.rep_count },
      reaction_counts: reactionCounts.get(row.id) ?? {},
    });
  }

  return { items, total };
}

export async function resolveFeedListScope(
  pool: Pool,
  query: Record<string, unknown>,
): Promise<
  | { ok: true; gameId?: string; communityId?: string }
  | { ok: false; message: string }
> {
  const rawGame = query.game_id;
  const rawCommunity = query.community_id;
  if (rawGame !== undefined && rawGame !== "" && rawCommunity !== undefined && rawCommunity !== "") {
    return { ok: false, message: "Specify at most one of game_id or community_id" };
  }
  if (rawGame !== undefined && rawGame !== "") {
    if (typeof rawGame !== "string") {
      return { ok: false, message: "game_id must be a string" };
    }
    const game = await resolveGameRef(rawGame);
    if (!game || !game.published) {
      return { ok: false, message: "Unknown game_id" };
    }
    return { ok: true, gameId: game.id };
  }
  if (rawCommunity !== undefined && rawCommunity !== "") {
    if (typeof rawCommunity !== "string") {
      return { ok: false, message: "community_id must be a string" };
    }
    const community = await resolveCommunityRef(rawCommunity);
    if (!community) {
      return { ok: false, message: "Unknown community_id" };
    }
    return { ok: true, communityId: community.id };
  }
  return { ok: true };
}
