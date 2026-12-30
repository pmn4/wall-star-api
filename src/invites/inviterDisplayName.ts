import type { Pool, PoolClient } from "pg";

import { playerPassesPublishGateSql } from "../../internal/privacy/canPublishForPlayer.js";
import {
  isServedAsStoredGeneratedAlias,
  resolveFallbackDisplayNameMapForGame,
  type LeaderboardAliasRowInput,
} from "../games/leaderboardAlias.js";
import { isPlayerUnder13, resolvePublicLeaderboardAlias } from "../../internal/privacy/under13PublicProjection.js";

type Db = Pool | PoolClient;

/** Same visibility rules as leaderboard reads — public invite surfaces only. */
export async function isPlayerPublicInviteVisible(
  db: Db,
  playerProfileId: string,
  gameId: string,
): Promise<boolean> {
  const res = await db.query<{ ok: string }>(
    `SELECT 1::text AS ok
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     JOIN player_profiles pp ON pp.id = gs.player_profile_id
     JOIN parent_settings ps ON ps.household_id = pp.household_id
     LEFT JOIN player_game_privacy pgp ON pgp.player_profile_id = pp.id
     WHERE gs.player_profile_id = $1::uuid
       AND gs.game_id = $2::uuid
       AND sr.published_to_leaderboard = true
       AND ps.leaderboard_opt_in = true
       AND COALESCE(pgp.show_on_leaderboard, false) = true
       AND ${playerPassesPublishGateSql()}
     LIMIT 1`,
    [playerProfileId, gameId],
  );
  return (res.rowCount ?? 0) > 0;
}

async function loadAliasRow(
  db: Db,
  playerProfileId: string,
  gameId: string,
): Promise<{ display_name: string | null; source: string | null } | null> {
  const res = await db.query<{ display_name: string | null; source: string | null }>(
    `SELECT display_name, source FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerProfileId, gameId],
  );
  return res.rows[0] ?? null;
}

/** Resolver path shared with bootstrap/leaderboard batching for one player. */
export async function resolveInviterLeaderboardDisplayName(
  db: Db,
  playerProfileId: string,
  gameId: string,
): Promise<string> {
  const row = await loadAliasRow(db, playerProfileId, gameId);
  const input: LeaderboardAliasRowInput = {
    playerProfileId,
    storedName: row?.display_name,
    source: row?.source,
  };
  const isUnder13 = await isPlayerUnder13(db, playerProfileId);
  if (isUnder13) {
    return resolvePublicLeaderboardAlias(db, playerProfileId, gameId, input, true);
  }
  if (isServedAsStoredGeneratedAlias(input)) {
    return row!.display_name!.trim();
  }
  const fallbackMap = await resolveFallbackDisplayNameMapForGame(db, gameId, [playerProfileId]);
  const fallback = fallbackMap.get(playerProfileId);
  if (!fallback) {
    throw new Error("Failed to resolve inviter leaderboard alias");
  }
  return fallback;
}

export async function resolvePublicInviterName(
  db: Db,
  playerProfileId: string | null,
  gameId: string | null,
): Promise<string | null> {
  if (!playerProfileId || !gameId) {
    return null;
  }
  const visible = await isPlayerPublicInviteVisible(db, playerProfileId, gameId);
  if (!visible) {
    return null;
  }
  return resolveInviterLeaderboardDisplayName(db, playerProfileId, gameId);
}

/** Household list: alias from created_by only; never claim display_name. */
export async function resolveHouseholdInviterName(
  db: Db,
  playerProfileId: string | null,
  gameId: string | null,
): Promise<string | null> {
  if (!playerProfileId || !gameId) {
    return null;
  }
  return resolveInviterLeaderboardDisplayName(db, playerProfileId, gameId);
}
