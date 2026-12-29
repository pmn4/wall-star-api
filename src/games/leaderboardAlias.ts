import { createHash, randomInt } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { GENERATED_LEADERBOARD_ALIAS_PATTERN, LEADERBOARD_ALIAS_WORDS } from "./leaderboardAliasWords.js";

type Db = Pool | PoolClient;

/** Integration tests: simulate alias failure for these player ids only (parallel-safe). */
export const simulateAliasFailureForPlayerIds = new Set<string>();

export type LeaderboardAliasSource = "generated" | "legacy";

function pickRandomGeneratedAlias(): string {
  const word = LEADERBOARD_ALIAS_WORDS[randomInt(LEADERBOARD_ALIAS_WORDS.length)] ?? "Star";
  const suffix = randomInt(10, 10_000);
  return `${word}${suffix}`;
}

/** Word must be allowlisted and suffix in 10..9999 (matches server generation). */
export function isAllowlistedGeneratedAlias(alias: string): boolean {
  const trimmed = alias.trim();
  if (!GENERATED_LEADERBOARD_ALIAS_PATTERN.test(trimmed)) {
    return false;
  }
  const match = /^([A-Z][a-z]+)([0-9]{2,4})$/.exec(trimmed);
  if (!match) {
    return false;
  }
  const word = match[1]!;
  const suffix = Number(match[2]);
  if (suffix < 10 || suffix > 9999) {
    return false;
  }
  return (LEADERBOARD_ALIAS_WORDS as readonly string[]).includes(word);
}

/** Stable in-memory alias when no generated row is served (legacy / missing row). */
export function deriveEphemeralLeaderboardAlias(
  playerProfileId: string,
  gameId: string,
  disambiguator = 0,
): string {
  const digest = createHash("sha256")
    .update(`${playerProfileId}:${gameId}:${disambiguator}`)
    .digest();
  const wordIdx = digest.readUInt32BE(0) % LEADERBOARD_ALIAS_WORDS.length;
  const suffix = 10 + (digest.readUInt32BE(4) % 9990);
  const word = LEADERBOARD_ALIAS_WORDS[wordIdx] ?? "Star";
  return `${word}${suffix}`;
}

type LeaderboardAliasRowInput = {
  playerProfileId: string;
  storedName: string | null | undefined;
  source: LeaderboardAliasSource | string | null | undefined;
};

/** Stable fallback for one player; bumps disambiguator only against game-wide stored generated names. */
export function resolveStableEphemeralLeaderboardAlias(
  playerProfileId: string,
  gameId: string,
  gameStoredGenerated: ReadonlySet<string>,
): string {
  for (let attempt = 0; attempt < 256; attempt++) {
    const name = deriveEphemeralLeaderboardAlias(playerProfileId, gameId, attempt);
    if (!gameStoredGenerated.has(name)) {
      return name;
    }
  }
  throw new Error("Failed to derive stable ephemeral leaderboard alias");
}

/** Ephemeral fallbacks are unique within one leaderboard response (same game). */
export function resolveUniqueLeaderboardDisplayNames(
  gameId: string,
  rows: LeaderboardAliasRowInput[],
  gameStoredGenerated: ReadonlySet<string>,
): string[] {
  const usedInResponse = new Set<string>();

  for (const row of rows) {
    if (
      row.source === "generated" &&
      row.storedName &&
      isAllowlistedGeneratedAlias(row.storedName)
    ) {
      usedInResponse.add(row.storedName.trim());
    }
  }

  return rows.map((row) => {
    if (
      row.source === "generated" &&
      row.storedName &&
      isAllowlistedGeneratedAlias(row.storedName)
    ) {
      return row.storedName.trim();
    }

    let attempt = 0;
    for (; attempt < 256; attempt++) {
      const candidate = deriveEphemeralLeaderboardAlias(row.playerProfileId, gameId, attempt);
      if (gameStoredGenerated.has(candidate)) {
        continue;
      }
      if (!usedInResponse.has(candidate)) {
        usedInResponse.add(candidate);
        return candidate;
      }
    }
    throw new Error("Failed to derive unique ephemeral leaderboard alias for response");
  });
}

function servedNameFromStorage(
  playerProfileId: string,
  gameId: string,
  storedName: string | null | undefined,
  source: LeaderboardAliasSource | string | null | undefined,
): string {
  if (source === "generated" && storedName && isAllowlistedGeneratedAlias(storedName)) {
    return storedName.trim();
  }
  return deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
}

/**
 * Read path: never writes. Serves stored name only when source=generated and allowlist-valid.
 */
export function resolveLeaderboardDisplayName(
  playerProfileId: string,
  gameId: string,
  storedName: string | null | undefined,
  source: LeaderboardAliasSource | string | null | undefined,
): string {
  return servedNameFromStorage(playerProfileId, gameId, storedName, source);
}

/**
 * Write path (set upload): inserts a generated row when none exists; never mutates legacy rows.
 */
export async function ensureLeaderboardAlias(
  db: Db,
  playerProfileId: string,
  gameId: string,
): Promise<string> {
  if (
    process.env.NODE_ENV === "test" &&
    simulateAliasFailureForPlayerIds.has(playerProfileId.toLowerCase())
  ) {
    throw new Error("simulated alias failure");
  }
  const existing = await db.query<{ display_name: string; source: string }>(
    `SELECT display_name, source FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerProfileId, gameId],
  );
  const row = existing.rows[0];
  if (row?.source === "generated" && isAllowlistedGeneratedAlias(row.display_name)) {
    return row.display_name.trim();
  }
  if (row) {
    return deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
  }

  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = pickRandomGeneratedAlias();
    if (!isAllowlistedGeneratedAlias(candidate)) {
      continue;
    }
    try {
      const inserted = await db.query<{ display_name: string }>(
        `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
         VALUES ($1::uuid, $2::uuid, $3, 'generated')
         ON CONFLICT (player_profile_id, game_id) DO NOTHING
         RETURNING display_name`,
        [playerProfileId, gameId, candidate],
      );
      if (inserted.rows[0]?.display_name) {
        return inserted.rows[0].display_name;
      }
      const afterRace = await db.query<{ display_name: string; source: string }>(
        `SELECT display_name, source FROM player_game_leaderboard_names
         WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
        [playerProfileId, gameId],
      );
      const raced = afterRace.rows[0];
      if (raced?.source === "generated" && isAllowlistedGeneratedAlias(raced.display_name)) {
        return raced.display_name.trim();
      }
      if (raced) {
        return deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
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