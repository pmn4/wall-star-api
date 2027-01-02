import type { Pool } from "pg";

import { playerPassesPublishGateSql } from "../../internal/privacy/canPublishForPlayer.js";
import {
  buildFallbackDisplayNameMapForGame,
  fetchAllStoredGeneratedNamesForGames,
  isServedAsStoredGeneratedAlias,
  resolveLeaderboardDisplayName,
  type LeaderboardAliasRowInput,
} from "../games/leaderboardAlias.js";
import {
  isActiveCommunityMember,
  loadPrivateGroupNameFieldsForPlayers,
  loadPublishGateByPlayer,
  resolvePrivateGroupOverlayName,
  type PrivateGroupNameFields,
} from "../../internal/privacy/privateGroupDisplayName.js";
import { loadUnder13FlagsForPlayers, resolvePublicLeaderboardAlias } from "../../internal/privacy/under13PublicProjection.js";

/**
 * Visible squad members use the same privacy bar as leaderboards:
 * published sets on a community-linked game, household opt-in, player show flag.
 */
export function visibleCommunityMembersAllSql(): string {
  return `
  SELECT cm.community_id, cm.player_profile_id
  FROM community_memberships cm
  JOIN communities c ON c.id = cm.community_id AND c.deleted_at IS NULL
  JOIN player_profiles pp ON pp.id = cm.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE cm.left_at IS NULL
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND ${playerPassesPublishGateSql()}
    AND EXISTS (
      SELECT 1
      FROM set_records sr
      JOIN game_sessions gs ON gs.id = sr.game_session_id
      JOIN community_games cg ON cg.game_id = gs.game_id AND cg.community_id = cm.community_id
      WHERE gs.player_profile_id = cm.player_profile_id
        AND sr.published_to_leaderboard = true
    )`;
}

export function visibleCommunityMemberSql(): string {
  return `
  SELECT cm.player_profile_id
  FROM community_memberships cm
  JOIN communities c ON c.id = cm.community_id AND c.deleted_at IS NULL
  JOIN player_profiles pp ON pp.id = cm.player_profile_id
  JOIN parent_settings ps ON ps.household_id = pp.household_id
  LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
  WHERE cm.community_id = $1::uuid
    AND cm.left_at IS NULL
    AND ps.leaderboard_opt_in = true
    AND COALESCE(pgp.show_on_leaderboard, false) = true
    AND ${playerPassesPublishGateSql()}
    AND EXISTS (
      SELECT 1
      FROM set_records sr
      JOIN game_sessions gs ON gs.id = sr.game_session_id
      JOIN community_games cg ON cg.game_id = gs.game_id AND cg.community_id = cm.community_id
      WHERE gs.player_profile_id = cm.player_profile_id
        AND sr.published_to_leaderboard = true
    )`;
}

export type CommunityLeaderRow = {
  leaderboard_display_name: string;
  rep_count: number;
};

export type CommunityMemberNameRow = {
  leaderboard_display_name: string;
};

export type CommunityPublicView = {
  visible_member_count: number;
  current_leader: CommunityLeaderRow | null;
  members: CommunityMemberNameRow[];
};

type AliasStorageRow = {
  stored: string | null;
  source: string | null;
};

async function buildDisplayNameMapForVisibleSet(
  pool: Pool,
  gameId: string,
  visiblePlayerIds: string[],
  aliasByPlayer: ReadonlyMap<string, AliasStorageRow>,
  storedGeneratedByGame: ReadonlyMap<string, Set<string>>,
  under13PlayersPreloaded?: Set<string>,
): Promise<Map<string, string>> {
  const sortedVisible = [...visiblePlayerIds].sort();
  const under13Players =
    under13PlayersPreloaded ?? (await loadUnder13FlagsForPlayers(pool, sortedVisible));
  const teenVisible = sortedVisible.filter((id) => !under13Players.has(id));
  const fallbackIds = teenVisible.filter((playerId) => {
    const stored = aliasByPlayer.get(playerId);
    return !isServedAsStoredGeneratedAlias({
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    });
  });
  const fallbackMap = buildFallbackDisplayNameMapForGame(
    gameId,
    fallbackIds,
    storedGeneratedByGame.get(gameId) ?? new Set(),
  );

  const result = new Map<string, string>();
  for (const playerId of sortedVisible) {
    const stored = aliasByPlayer.get(playerId);
    const input: LeaderboardAliasRowInput = {
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    };
    if (under13Players.has(playerId)) {
      result.set(
        playerId,
        await resolvePublicLeaderboardAlias(pool, playerId, gameId, input, true),
      );
      continue;
    }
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

/** Same as buildDisplayNameMapForVisibleSet without per-player DB (under-13 names must be pre-resolved). */
function buildDisplayNameMapForVisibleSetSync(
  gameId: string,
  visiblePlayerIds: string[],
  aliasByPlayer: ReadonlyMap<string, AliasStorageRow>,
  storedGeneratedByGame: ReadonlyMap<string, Set<string>>,
  under13Players: ReadonlySet<string>,
  under13DisplayNameByGameAndPlayer: ReadonlyMap<string, string>,
): Map<string, string> {
  const sortedVisible = [...visiblePlayerIds].sort();
  const teenVisible = sortedVisible.filter((id) => !under13Players.has(id));
  const fallbackIds = teenVisible.filter((playerId) => {
    const stored = aliasByPlayer.get(playerId);
    return !isServedAsStoredGeneratedAlias({
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    });
  });
  const fallbackMap = buildFallbackDisplayNameMapForGame(
    gameId,
    fallbackIds,
    storedGeneratedByGame.get(gameId) ?? new Set(),
  );

  const result = new Map<string, string>();
  for (const playerId of sortedVisible) {
    const stored = aliasByPlayer.get(playerId);
    const input: LeaderboardAliasRowInput = {
      playerProfileId: playerId,
      storedName: stored?.stored,
      source: stored?.source,
    };
    if (under13Players.has(playerId)) {
      const resolved = under13DisplayNameByGameAndPlayer.get(`${gameId}:${playerId}`);
      if (!resolved) {
        throw new Error("Missing pre-resolved under-13 display name for community list");
      }
      result.set(playerId, resolved);
      continue;
    }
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

async function resolveUnder13DisplayNamesForList(
  pool: Pool,
  entries: ReadonlyArray<{
    gameId: string;
    playerId: string;
    input: LeaderboardAliasRowInput;
  }>,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  if (entries.length === 0) {
    return resolved;
  }
  await Promise.all(
    entries.map(async ({ gameId, playerId, input }) => {
      const name = await resolvePublicLeaderboardAlias(pool, playerId, gameId, input, true);
      resolved.set(`${gameId}:${playerId}`, name);
    }),
  );
  return resolved;
}

type PrivateGroupOverlayPreload = {
  viewerMemberCommunityIds: Set<string>;
  privateFieldsByPlayer: ReadonlyMap<string, PrivateGroupNameFields>;
  publishGatesByPlayer: ReadonlyMap<string, boolean>;
};

function applyPrivateGroupNameOverlaySync(
  communityId: string,
  visiblePlayerIds: string[],
  namesByPlayer: Map<string, string>,
  viewer: CommunityViewerContext | undefined,
  preload: PrivateGroupOverlayPreload | undefined,
): Map<string, string> {
  const viewerId = viewer?.viewerPlayerProfileId;
  if (!viewerId || !preload?.viewerMemberCommunityIds.has(communityId)) {
    return namesByPlayer;
  }
  const overlaid = new Map<string, string>();
  for (const playerId of visiblePlayerIds) {
    const alias = namesByPlayer.get(playerId);
    if (!alias) {
      continue;
    }
    overlaid.set(
      playerId,
      resolvePrivateGroupOverlayName(
        alias,
        preload.privateFieldsByPlayer.get(playerId),
        true,
        preload.publishGatesByPlayer.get(playerId) === true,
      ),
    );
  }
  return overlaid;
}

export type CommunityViewerContext = {
  /** Device-authenticated player; when set and a member of the community, private group names may apply. */
  viewerPlayerProfileId?: string | null;
};

async function applyPrivateGroupNameOverlay(
  pool: Pool,
  communityId: string,
  visiblePlayerIds: string[],
  namesByPlayer: Map<string, string>,
  viewer: CommunityViewerContext | undefined,
): Promise<Map<string, string>> {
  const viewerId = viewer?.viewerPlayerProfileId;
  if (!viewerId) {
    return namesByPlayer;
  }
  const viewerIsMember = await isActiveCommunityMember(pool, communityId, viewerId);
  if (!viewerIsMember) {
    return namesByPlayer;
  }
  const privateFields = await loadPrivateGroupNameFieldsForPlayers(pool, visiblePlayerIds);
  const publishGates = await loadPublishGateByPlayer(pool, visiblePlayerIds);
  const overlaid = new Map<string, string>();
  for (const playerId of visiblePlayerIds) {
    const alias = namesByPlayer.get(playerId);
    if (!alias) {
      continue;
    }
    overlaid.set(
      playerId,
      resolvePrivateGroupOverlayName(
        alias,
        privateFields.get(playerId),
        true,
        publishGates.get(playerId) === true,
      ),
    );
  }
  return overlaid;
}

async function loadPrimaryGameIdByCommunityId(pool: Pool): Promise<Map<string, string>> {
  const res = await pool.query<{ community_id: string; game_id: string }>(
    `SELECT DISTINCT ON (community_id) community_id::text, game_id::text
     FROM community_games
     ORDER BY community_id, game_id ASC`,
  );
  return new Map(res.rows.map((row) => [row.community_id, row.game_id]));
}

async function loadPrimaryCommunityGameId(pool: Pool, communityId: string): Promise<string | null> {
  const res = await pool.query<{ game_id: string }>(
    `SELECT game_id::text FROM community_games
     WHERE community_id = $1::uuid
     ORDER BY game_id ASC
     LIMIT 1`,
    [communityId],
  );
  return res.rows[0]?.game_id ?? null;
}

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

async function loadLeaderRowForCommunity(
  pool: Pool,
  communityId: string,
): Promise<{ player_profile_id: string; rep_count: number } | null> {
  const leader = await pool.query<{
    player_profile_id: string;
    rep_count: number;
  }>(
    `WITH visible AS (${visibleCommunityMemberSql()}),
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
     SELECT player_profile_id::text, rep_count
     FROM ranked
     WHERE rank = 1`,
    [communityId],
  );
  return leader.rows[0] ?? null;
}

async function loadLeaderRowsByCommunityId(
  pool: Pool,
): Promise<Map<string, { player_profile_id: string; rep_count: number }>> {
  const leader = await pool.query<{
    community_id: string;
    player_profile_id: string;
    rep_count: number;
  }>(
    `WITH visible AS (${visibleCommunityMembersAllSql()}),
     player_best AS (
       SELECT DISTINCT ON (v.community_id, gs.player_profile_id)
              v.community_id,
              gs.player_profile_id,
              sr.rep_count,
              sr.uploaded_at
       FROM visible v
       JOIN game_sessions gs ON gs.player_profile_id = v.player_profile_id
       JOIN set_records sr ON sr.game_session_id = gs.id
       JOIN community_games cg ON cg.game_id = gs.game_id AND cg.community_id = v.community_id
       WHERE sr.published_to_leaderboard = true
       ORDER BY v.community_id, gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC
     ),
     ranked AS (
       SELECT pb.community_id,
              pb.player_profile_id,
              pb.rep_count,
              ROW_NUMBER() OVER (
                PARTITION BY pb.community_id
                ORDER BY pb.rep_count DESC, pb.uploaded_at ASC, pb.player_profile_id ASC
              )::int AS rank
       FROM player_best pb
     )
     SELECT community_id::text, player_profile_id::text, rep_count
     FROM ranked
     WHERE rank = 1`,
  );
  return new Map(
    leader.rows.map((row) => [
      row.community_id,
      { player_profile_id: row.player_profile_id, rep_count: row.rep_count },
    ]),
  );
}

async function loadVisiblePlayerIdsByCommunityId(pool: Pool): Promise<Map<string, string[]>> {
  const res = await pool.query<{ community_id: string; player_profile_id: string }>(
    `SELECT community_id::text, player_profile_id::text
     FROM (${visibleCommunityMembersAllSql()}) AS visible
     ORDER BY community_id, player_profile_id`,
  );
  const byCommunity = new Map<string, string[]>();
  for (const row of res.rows) {
    const list = byCommunity.get(row.community_id) ?? [];
    list.push(row.player_profile_id);
    byCommunity.set(row.community_id, list);
  }
  return byCommunity;
}

/** One name-resolution pass for visible members and the leader (same fallback disambiguation set). */
export async function loadCommunityPublicView(
  pool: Pool,
  communityId: string,
  viewer?: CommunityViewerContext,
): Promise<CommunityPublicView> {
  const gameId = await loadPrimaryCommunityGameId(pool, communityId);
  if (!gameId) {
    return { visible_member_count: 0, current_leader: null, members: [] };
  }

  const members = await pool.query<{ player_profile_id: string }>(
    `WITH visible AS (${visibleCommunityMemberSql()})
     SELECT player_profile_id::text FROM visible
     ORDER BY player_profile_id ASC`,
    [communityId],
  );
  const visiblePlayerIds = members.rows.map((row) => row.player_profile_id);
  if (visiblePlayerIds.length === 0) {
    return { visible_member_count: 0, current_leader: null, members: [] };
  }

  const leaderRow = await loadLeaderRowForCommunity(pool, communityId);
  const aliasByPlayer = await loadAliasRowsForPlayers(pool, gameId, visiblePlayerIds);
  const storedGeneratedByGame = await fetchAllStoredGeneratedNamesForGames(pool, [gameId]);
  const under13OnPage = await loadUnder13FlagsForPlayers(pool, visiblePlayerIds);
  let namesByPlayer = await buildDisplayNameMapForVisibleSet(
    pool,
    gameId,
    visiblePlayerIds,
    aliasByPlayer,
    storedGeneratedByGame,
    under13OnPage,
  );
  namesByPlayer = await applyPrivateGroupNameOverlay(
    pool,
    communityId,
    visiblePlayerIds,
    namesByPlayer,
    viewer,
  );

  const memberNames = visiblePlayerIds
    .map((playerId) => namesByPlayer.get(playerId))
    .filter((name): name is string => !!name)
    .sort((a, b) => a.localeCompare(b))
    .map((leaderboard_display_name) => ({ leaderboard_display_name }));

  let current_leader: CommunityLeaderRow | null = null;
  if (leaderRow) {
    const leaderboard_display_name = namesByPlayer.get(leaderRow.player_profile_id);
    if (leaderboard_display_name) {
      current_leader = { leaderboard_display_name, rep_count: leaderRow.rep_count };
    }
  }

  return {
    visible_member_count: visiblePlayerIds.length,
    current_leader,
    members: memberNames,
  };
}

export type CommunityListRow = {
  id: string;
  slug: string;
  name: string;
  visible_member_count: number;
  current_leader: CommunityLeaderRow | null;
  /** Present only when the caller is device-authenticated; active membership for that player. */
  is_member?: boolean;
};

export type CommunityListCatalogOptions = CommunityViewerContext & {
  /** When set, each row includes is_member for the authenticated viewer. */
  activeMembershipCommunityIds?: Set<string>;
};

function withViewerMembershipFlag(
  row: Omit<CommunityListRow, "is_member">,
  activeMembershipCommunityIds: Set<string> | undefined,
): CommunityListRow {
  if (activeMembershipCommunityIds === undefined) {
    return row;
  }
  return { ...row, is_member: activeMembershipCommunityIds.has(row.id) };
}

/** Batched list stats: query count does not grow with community count. */
export async function loadCommunityListCatalog(
  pool: Pool,
  options?: CommunityListCatalogOptions,
): Promise<CommunityListRow[]> {
  const viewer = options;
  const activeMembershipCommunityIds = options?.activeMembershipCommunityIds;
  const communities = await pool.query<{ id: string; slug: string; name: string }>(
    `SELECT id::text, slug, name FROM communities WHERE visibility = 'public' AND deleted_at IS NULL ORDER BY name`,
  );
  const [visibleByCommunity, leadersByCommunity, primaryGameByCommunity] = await Promise.all([
    loadVisiblePlayerIdsByCommunityId(pool),
    loadLeaderRowsByCommunityId(pool),
    loadPrimaryGameIdByCommunityId(pool),
  ]);

  const gameIds = [...new Set(primaryGameByCommunity.values())];
  const storedGeneratedByGame = await fetchAllStoredGeneratedNamesForGames(pool, gameIds);
  const aliasRows =
    gameIds.length === 0
      ? { rows: [] as { game_id: string; player_profile_id: string; stored_display_name: string | null; stored_source: string | null }[] }
      : await pool.query<{
          game_id: string;
          player_profile_id: string;
          stored_display_name: string | null;
          stored_source: string | null;
        }>(
          `SELECT game_id::text, player_profile_id::text, display_name AS stored_display_name, source AS stored_source
           FROM player_game_leaderboard_names
           WHERE game_id = ANY($1::uuid[])`,
          [gameIds],
        );
  const aliasByGameAndPlayer = new Map<string, AliasStorageRow>();
  for (const row of aliasRows.rows) {
    aliasByGameAndPlayer.set(`${row.game_id}:${row.player_profile_id}`, {
      stored: row.stored_display_name,
      source: row.stored_source,
    });
  }

  const allVisiblePlayerIds = [...new Set([...visibleByCommunity.values()].flat())];
  const under13AllVisible = await loadUnder13FlagsForPlayers(pool, allVisiblePlayerIds);

  const under13ResolveEntries: {
    gameId: string;
    playerId: string;
    input: LeaderboardAliasRowInput;
  }[] = [];
  for (const row of communities.rows) {
    const visiblePlayerIds = visibleByCommunity.get(row.id) ?? [];
    const gameId = primaryGameByCommunity.get(row.id);
    if (!gameId || visiblePlayerIds.length === 0) {
      continue;
    }
    for (const playerId of visiblePlayerIds) {
      if (!under13AllVisible.has(playerId)) {
        continue;
      }
      const stored = aliasByGameAndPlayer.get(`${gameId}:${playerId}`);
      under13ResolveEntries.push({
        gameId,
        playerId,
        input: {
          playerProfileId: playerId,
          storedName: stored?.stored,
          source: stored?.source,
        },
      });
    }
  }
  const under13DisplayNameByGameAndPlayer = await resolveUnder13DisplayNamesForList(
    pool,
    under13ResolveEntries,
  );

  let privateGroupOverlayPreload: PrivateGroupOverlayPreload | undefined;
  const viewerId = viewer?.viewerPlayerProfileId;
  if (viewerId && activeMembershipCommunityIds) {
    // One preload for the whole catalog — no per-community membership or privacy round trips.
    const [privateFieldsByPlayer, publishGatesByPlayer] = await Promise.all([
      loadPrivateGroupNameFieldsForPlayers(pool, allVisiblePlayerIds),
      loadPublishGateByPlayer(pool, allVisiblePlayerIds),
    ]);
    privateGroupOverlayPreload = {
      viewerMemberCommunityIds: activeMembershipCommunityIds,
      privateFieldsByPlayer,
      publishGatesByPlayer,
    };
  }

  const rows: CommunityListRow[] = [];
  for (const row of communities.rows) {
    const visiblePlayerIds = visibleByCommunity.get(row.id) ?? [];
    const leaderRow = leadersByCommunity.get(row.id);
    if (visiblePlayerIds.length === 0) {
      rows.push(
        withViewerMembershipFlag(
          {
            id: row.id,
            slug: row.slug,
            name: row.name,
            visible_member_count: 0,
            current_leader: null,
          },
          activeMembershipCommunityIds,
        ),
      );
      continue;
    }

    const gameId = primaryGameByCommunity.get(row.id);
    if (!gameId) {
      rows.push(
        withViewerMembershipFlag(
          {
            id: row.id,
            slug: row.slug,
            name: row.name,
            visible_member_count: visiblePlayerIds.length,
            current_leader: null,
          },
          activeMembershipCommunityIds,
        ),
      );
      continue;
    }

    const aliasByPlayer = new Map<string, AliasStorageRow>();
    for (const playerId of visiblePlayerIds) {
      const stored = aliasByGameAndPlayer.get(`${gameId}:${playerId}`);
      if (stored) {
        aliasByPlayer.set(playerId, stored);
      }
    }
    const under13ForCommunity = new Set(
      visiblePlayerIds.filter((id) => under13AllVisible.has(id)),
    );
    let namesByPlayer = buildDisplayNameMapForVisibleSetSync(
      gameId,
      visiblePlayerIds,
      aliasByPlayer,
      storedGeneratedByGame,
      under13ForCommunity,
      under13DisplayNameByGameAndPlayer,
    );
    namesByPlayer = applyPrivateGroupNameOverlaySync(
      row.id,
      visiblePlayerIds,
      namesByPlayer,
      viewer,
      privateGroupOverlayPreload,
    );

    let current_leader: CommunityLeaderRow | null = null;
    if (leaderRow) {
      const leaderboard_display_name = namesByPlayer.get(leaderRow.player_profile_id);
      if (leaderboard_display_name) {
        current_leader = { leaderboard_display_name, rep_count: leaderRow.rep_count };
      }
    }

    rows.push(
      withViewerMembershipFlag(
        {
          id: row.id,
          slug: row.slug,
          name: row.name,
          visible_member_count: visiblePlayerIds.length,
          current_leader,
        },
        activeMembershipCommunityIds,
      ),
    );
  }
  return rows;
}

export async function countVisibleCommunityMembers(pool: Pool, communityId: string): Promise<number> {
  const result = await pool.query<{ total: string }>(
    `WITH visible AS (${visibleCommunityMemberSql()})
     SELECT COUNT(*)::text AS total FROM visible`,
    [communityId],
  );
  return Number(result.rows[0]?.total ?? "0");
}

export async function loadVisibleCommunityMemberNames(
  pool: Pool,
  communityId: string,
): Promise<CommunityMemberNameRow[]> {
  const view = await loadCommunityPublicView(pool, communityId);
  return view.members;
}

export async function loadCommunityCurrentLeader(
  pool: Pool,
  communityId: string,
): Promise<CommunityLeaderRow | null> {
  const view = await loadCommunityPublicView(pool, communityId);
  return view.current_leader;
}
