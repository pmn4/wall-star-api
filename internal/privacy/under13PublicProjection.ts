import type { Pool, PoolClient } from "pg";

import {
  ensureLeaderboardAlias,
  isAllowlistedGeneratedAlias,
  isServedAsStoredGeneratedAlias,
  resolveLeaderboardDisplayName,
  type LeaderboardAliasRowInput,
} from "../../src/games/leaderboardAlias.js";

type Db = Pool | PoolClient;

const under13Cache = new Map<string, boolean>();

export function resetUnder13PlayerCacheForTests(): void {
  under13Cache.clear();
}

export async function isPlayerUnder13(db: Db, playerProfileId: string): Promise<boolean> {
  const cached = under13Cache.get(playerProfileId);
  if (cached !== undefined) {
    return cached;
  }
  const res = await db.query<{ is_under_13: boolean }>(
    `SELECT is_under_13 FROM player_profiles WHERE id = $1::uuid LIMIT 1`,
    [playerProfileId],
  );
  const value = res.rows[0]?.is_under_13 === true;
  under13Cache.set(playerProfileId, value);
  return value;
}

export async function loadUnder13FlagsForPlayers(
  db: Db,
  playerIds: string[],
): Promise<Set<string>> {
  const under13 = new Set<string>();
  if (playerIds.length === 0) {
    return under13;
  }
  const res = await db.query<{ id: string }>(
    `SELECT id::text FROM player_profiles
     WHERE id = ANY($1::uuid[]) AND is_under_13 = true`,
    [playerIds],
  );
  for (const row of res.rows) {
    under13.add(row.id);
    under13Cache.set(row.id, true);
  }
  return under13;
}

/**
 * Under-13 public surfaces never serve legacy/free-text aliases — generated allowlist only.
 */
export async function resolvePublicLeaderboardAlias(
  db: Db,
  playerProfileId: string,
  gameId: string,
  row: LeaderboardAliasRowInput,
  isUnder13: boolean,
): Promise<string> {
  if (!isUnder13) {
    return resolveLeaderboardDisplayName(
      playerProfileId,
      gameId,
      row.storedName,
      row.source,
    );
  }
  if (isServedAsStoredGeneratedAlias(row)) {
    return row.storedName!.trim();
  }
  const generated = await ensureLeaderboardAlias(db, playerProfileId, gameId);
  if (!isAllowlistedGeneratedAlias(generated)) {
    throw new Error("Under-13 alias must be allowlisted generated");
  }
  return generated;
}

export const UNDER13_LEADERBOARD_ENTRY_KEYS = ["rank", "leaderboard_display_name", "best_total_reps"] as const;

export const UNDER13_FEED_ITEM_KEYS = [
  "id",
  "event_type",
  "created_at",
  "game_id",
  "leaderboard_display_name",
  "set",
  "reaction_counts",
] as const;

export const UNDER13_FEED_SET_KEYS = ["rep_count"] as const;

export const UNDER13_COMMUNITY_MEMBER_KEYS = ["leaderboard_display_name"] as const;

export const UNDER13_COMMUNITY_LEADER_KEYS = ["leaderboard_display_name", "rep_count"] as const;

export const UNDER13_BOOTSTRAP_LEADER_KEYS = ["leaderboard_display_name", "rep_count"] as const;

export const UNDER13_PUBLIC_INVITE_KEYS = [
  "id",
  "code",
  "game_id",
  "game_title",
  "inviter_name",
  "community_name",
  "status",
  "last_error_message",
  "created_label",
] as const;

export function assertExactObjectKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = Object.keys(obj).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((k, i) => k !== expected[i])) {
    throw new Error(`Unexpected keys: ${keys.join(", ")} (expected ${expected.join(", ")})`);
  }
}
