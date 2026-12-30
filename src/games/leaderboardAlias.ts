import { createHash, randomInt } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { GENERATED_LEADERBOARD_ALIAS_PATTERN, LEADERBOARD_ALIAS_WORDS } from "./leaderboardAliasWords.js";

type Db = Pool | PoolClient;

/** Checked-out clients are used inside explicit BEGIN…COMMIT (invite create); pool autocommits per statement. */
function dbUsesSavepointsForAliasRetries(db: Db): boolean {
  return typeof (db as PoolClient).release === "function";
}

/** Integration tests: simulate alias failure for these player ids only (parallel-safe). */
export const simulateAliasFailureForPlayerIds = new Set<string>();

/** Integration tests: force probe-0 alias for every player in this game (collision scenarios). */
let testForceProbeZeroNameByGameId = new Map<string, string>();

/** Integration tests: force ensureLeaderboardAlias to try these generated names in order (per player). */
let testGeneratedAliasQueueByPlayer = new Map<string, string[]>();

export function armTestGeneratedAliasQueueForTests(
  playerProfileId: string,
  candidates: readonly string[],
): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  testGeneratedAliasQueueByPlayer.set(playerProfileId.toLowerCase(), [...candidates]);
}

export function clearTestGeneratedAliasQueueForTests(playerProfileId?: string): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  if (playerProfileId) {
    testGeneratedAliasQueueByPlayer.delete(playerProfileId.toLowerCase());
    return;
  }
  testGeneratedAliasQueueByPlayer = new Map();
}

export function armTestProbeZeroCollisionForGame(gameId: string, name: string): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  testForceProbeZeroNameByGameId.set(gameId, name);
}

export function clearTestProbeZeroCollisionForGame(gameId?: string): void {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  if (gameId) {
    testForceProbeZeroNameByGameId.delete(gameId);
    return;
  }
  testForceProbeZeroNameByGameId = new Map();
}

export type LeaderboardAliasSource = "generated" | "legacy";

function pickRandomGeneratedAlias(playerProfileId: string): string {
  if (process.env.NODE_ENV === "test") {
    const queued = testGeneratedAliasQueueByPlayer.get(playerProfileId.toLowerCase());
    if (queued?.length) {
      return queued.shift()!;
    }
  }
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
  if (process.env.NODE_ENV === "test" && disambiguator === 0) {
    const forced = testForceProbeZeroNameByGameId.get(gameId);
    if (forced) {
      return forced;
    }
  }
  const digest = createHash("sha256")
    .update(`${playerProfileId}:${gameId}:${disambiguator}`)
    .digest();
  const wordIdx = digest.readUInt32BE(0) % LEADERBOARD_ALIAS_WORDS.length;
  const suffix = 10 + (digest.readUInt32BE(4) % 9990);
  const word = LEADERBOARD_ALIAS_WORDS[wordIdx] ?? "Star";
  return `${word}${suffix}`;
}

export type LeaderboardAliasRowInput = {
  playerProfileId: string;
  storedName: string | null | undefined;
  source: LeaderboardAliasSource | string | null | undefined;
};

export function isServedAsStoredGeneratedAlias(row: LeaderboardAliasRowInput): boolean {
  return (
    row.source === "generated" &&
    !!row.storedName &&
    isAllowlistedGeneratedAlias(row.storedName)
  );
}

/** Deterministic fallback names for a game (player id order tie-break), given known stored generated hits. */
export function buildFallbackDisplayNameMapForGame(
  gameId: string,
  fallbackPlayerIds: string[],
  knownStoredGenerated: ReadonlySet<string>,
): Map<string, string> {
  const sorted = [...fallbackPlayerIds].sort();
  const taken = new Set(knownStoredGenerated);
  const assigned = new Map<string, string>();
  for (const playerId of sorted) {
    let found = false;
    for (let attempt = 0; attempt < 256; attempt++) {
      const name = deriveEphemeralLeaderboardAlias(playerId, gameId, attempt);
      if (!taken.has(name)) {
        assigned.set(playerId, name);
        taken.add(name);
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error("Failed to derive stable ephemeral leaderboard alias");
    }
  }
  return assigned;
}

/** All allowlisted stored generated names per game (one batched query for many games). */
export async function fetchAllStoredGeneratedNamesForGames(
  db: Db,
  gameIds: string[],
): Promise<Map<string, Set<string>>> {
  const byGame = new Map<string, Set<string>>();
  for (const gameId of gameIds) {
    byGame.set(gameId, new Set());
  }
  if (gameIds.length === 0) {
    return byGame;
  }
  const res = await db.query<{ game_id: string; display_name: string }>(
    `SELECT game_id::text, display_name FROM player_game_leaderboard_names
     WHERE source = 'generated' AND game_id = ANY($1::uuid[])`,
    [gameIds],
  );
  for (const row of res.rows) {
    if (!isAllowlistedGeneratedAlias(row.display_name)) {
      continue;
    }
    const set = byGame.get(row.game_id) ?? new Set<string>();
    set.add(row.display_name.trim());
    byGame.set(row.game_id, set);
  }
  return byGame;
}

/** Load stored generated aliases once, then assign fallbacks in memory for many games. */
export async function resolveFallbackDisplayNameMapsForGames(
  db: Db,
  fallbackPlayerIdsByGameId: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, Map<string, string>>> {
  const gameIds = [...fallbackPlayerIdsByGameId.keys()];
  const storedByGame = await fetchAllStoredGeneratedNamesForGames(db, gameIds);
  const result = new Map<string, Map<string, string>>();
  for (const [gameId, playerIds] of fallbackPlayerIdsByGameId) {
    result.set(
      gameId,
      buildFallbackDisplayNameMapForGame(
        gameId,
        [...playerIds],
        storedByGame.get(gameId) ?? new Set(),
      ),
    );
  }
  return result;
}

/** Same resolver path as bootstrap batch: one game-wide stored-alias load, in-memory assignment. */
export async function resolveFallbackDisplayNameMapForGame(
  db: Db,
  gameId: string,
  fallbackPlayerIds: string[],
): Promise<Map<string, string>> {
  const maps = await resolveFallbackDisplayNameMapsForGames(db, new Map([[gameId, fallbackPlayerIds]]));
  return maps.get(gameId) ?? new Map();
}

/** Ephemeral fallbacks are unique within one leaderboard response (same game). */
export function resolveUniqueLeaderboardDisplayNames(
  rows: LeaderboardAliasRowInput[],
  fallbackDisplayNameByPlayerId: ReadonlyMap<string, string>,
  gameId: string,
): string[] {
  const usedInResponse = new Set<string>();

  for (const row of rows) {
    if (isServedAsStoredGeneratedAlias(row)) {
      usedInResponse.add(row.storedName!.trim());
    }
  }

  return rows.map((row) => {
    if (isServedAsStoredGeneratedAlias(row)) {
      return row.storedName!.trim();
    }

    let name = fallbackDisplayNameByPlayerId.get(row.playerProfileId);
    if (!name || usedInResponse.has(name)) {
      name = undefined;
      for (let attempt = 0; attempt < 256; attempt++) {
        const candidate = deriveEphemeralLeaderboardAlias(row.playerProfileId, gameId, attempt);
        if (!usedInResponse.has(candidate)) {
          name = candidate;
          break;
        }
      }
    }
    if (!name || usedInResponse.has(name)) {
      throw new Error("Failed to derive unique ephemeral leaderboard alias for response");
    }
    usedInResponse.add(name);
    return name;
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
  const under13Row = await db.query<{ is_under_13: boolean }>(
    `SELECT is_under_13 FROM player_profiles WHERE id = $1::uuid LIMIT 1`,
    [playerProfileId],
  );
  const isUnder13 = under13Row.rows[0]?.is_under_13 === true;

  const existing = await db.query<{ display_name: string; source: string }>(
    `SELECT display_name, source FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerProfileId, gameId],
  );
  const row = existing.rows[0];
  if (row?.source === "generated" && isAllowlistedGeneratedAlias(row.display_name)) {
    return row.display_name.trim();
  }
  if (row && !isUnder13) {
    return deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
  }

  const useSavepoints = dbUsesSavepointsForAliasRetries(db);

  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = pickRandomGeneratedAlias(playerProfileId);
    if (!isAllowlistedGeneratedAlias(candidate)) {
      continue;
    }
    const savepoint = `alias_sp_${attempt}`;
    if (useSavepoints) {
      await db.query(`SAVEPOINT ${savepoint}`);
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
        if (useSavepoints) {
          await db.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return inserted.rows[0].display_name;
      }
      const afterRace = await db.query<{ display_name: string; source: string }>(
        `SELECT display_name, source FROM player_game_leaderboard_names
         WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
        [playerProfileId, gameId],
      );
      const raced = afterRace.rows[0];
      if (raced?.source === "generated" && isAllowlistedGeneratedAlias(raced.display_name)) {
        if (useSavepoints) {
          await db.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return raced.display_name.trim();
      }
      if (raced) {
        if (useSavepoints) {
          await db.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
      }
      if (useSavepoints) {
        await db.query(`RELEASE SAVEPOINT ${savepoint}`);
      }
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        if (useSavepoints) {
          await db.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        }
        continue;
      }
      if (useSavepoints) {
        await db.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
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
