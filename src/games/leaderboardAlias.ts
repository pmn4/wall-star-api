import { randomInt } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { GENERATED_LEADERBOARD_ALIAS_PATTERN, LEADERBOARD_ALIAS_WORDS } from "./leaderboardAliasWords.js";

type Db = Pool | PoolClient;

/** Integration tests: simulate alias failure for these player ids only (parallel-safe). */
export const simulateAliasFailureForPlayerIds = new Set<string>();

function pickGeneratedAlias(): string {
  const word = LEADERBOARD_ALIAS_WORDS[randomInt(LEADERBOARD_ALIAS_WORDS.length)] ?? "Star";
  const suffix = randomInt(10, 10_000);
  return `${word}${suffix}`;
}

/** True when the alias matches server allowlist generation (not legacy/free-text). */
export function isServerGeneratedLeaderboardAlias(alias: string): boolean {
  return GENERATED_LEADERBOARD_ALIAS_PATTERN.test(alias.trim());
}

async function clearStoredAlias(db: Db, playerProfileId: string, gameId: string): Promise<void> {
  await db.query(
    `DELETE FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerProfileId, gameId],
  );
}

/**
 * Resolve the public leaderboard name: only server-generated aliases are returned.
 * Legacy or manual free-text rows are replaced on read (pending product decision on writes).
 */
export async function resolveLeaderboardDisplayName(
  db: Db,
  playerProfileId: string,
  gameId: string,
  storedName: string | null | undefined,
): Promise<string> {
  const trimmed = storedName?.trim();
  if (trimmed && isServerGeneratedLeaderboardAlias(trimmed)) {
    return trimmed;
  }
  if (trimmed) {
    await clearStoredAlias(db, playerProfileId, gameId);
  }
  return ensureLeaderboardAlias(db, playerProfileId, gameId);
}

/** Insert a random allowlisted alias for this player+game; idempotent if one already exists. */
export async function ensureLeaderboardAlias(
  db: Db,
  playerProfileId: string,
  gameId: string,
): Promise<string> {
  if (simulateAliasFailureForPlayerIds.has(playerProfileId.toLowerCase())) {
    throw new Error("simulated alias failure");
  }
  const existing = await db.query<{ display_name: string }>(
    `SELECT display_name FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerProfileId, gameId],
  );
  const row = existing.rows[0];
  if (row?.display_name && isServerGeneratedLeaderboardAlias(row.display_name)) {
    return row.display_name;
  }
  if (row?.display_name) {
    await clearStoredAlias(db, playerProfileId, gameId);
  }

  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = pickGeneratedAlias();
    if (!GENERATED_LEADERBOARD_ALIAS_PATTERN.test(candidate)) {
      continue;
    }
    try {
      const inserted = await db.query<{ display_name: string }>(
        `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name)
         VALUES ($1::uuid, $2::uuid, $3)
         ON CONFLICT (player_profile_id, game_id) DO NOTHING
         RETURNING display_name`,
        [playerProfileId, gameId, candidate],
      );
      if (inserted.rows[0]?.display_name) {
        return inserted.rows[0].display_name;
      }
      const afterRace = await db.query<{ display_name: string }>(
        `SELECT display_name FROM player_game_leaderboard_names
         WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
        [playerProfileId, gameId],
      );
      const name = afterRace.rows[0]?.display_name;
      if (name && isServerGeneratedLeaderboardAlias(name)) {
        return name;
      }
      if (name) {
        await clearStoredAlias(db, playerProfileId, gameId);
      }
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        continue;
      }
      throw err;
    }
  }
  throw new Error("Failed to allocate leaderboard alias");
}

export function aliasRevealsPlayerId(alias: string, playerProfileId: string): boolean {
  const compact = playerProfileId.replace(/-/g, "").toLowerCase();
  const lower = alias.toLowerCase();
  for (let len = 4; len <= 8; len++) {
    if (compact.includes(lower) || lower.includes(compact.slice(0, len))) {
      return true;
    }
  }
  return compact.split("").some((_, i) => {
    const chunk = compact.slice(i, i + 6);
    return chunk.length >= 6 && lower.includes(chunk);
  });
}