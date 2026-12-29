import { createHash, randomInt } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { GENERATED_LEADERBOARD_ALIAS_PATTERN, LEADERBOARD_ALIAS_WORDS } from "./leaderboardAliasWords.js";

type Db = Pool | PoolClient;

/** Integration tests: simulate alias failure for these player ids only (parallel-safe). */
export const simulateAliasFailureForPlayerIds = new Set<string>();

/** Integration tests: force probe-0 alias for every player in this game (collision scenarios). */
let testForceProbeZeroNameByGameId = new Map<string, string>();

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

export async function fetchStoredGeneratedAmongCandidates(
  db: Db,
  gameId: string,
  candidateNames: string[],
): Promise<Set<string>> {
  const byGame = await fetchStoredGeneratedAmongCandidatesForGames(db, new Map([[gameId, candidateNames]]));
  return byGame.get(gameId) ?? new Set();
}

/** One query for candidate (game_id, display_name) pairs across many games. */
export async function fetchStoredGeneratedAmongCandidatesForGames(
  db: Db,
  candidateNamesByGameId: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, Set<string>>> {
  const gameIds: string[] = [];
  const candidateNames: string[] = [];
  for (const [gameId, names] of candidateNamesByGameId) {
    for (const name of names) {
      gameIds.push(gameId);
      candidateNames.push(name);
    }
  }
  const hitsByGame = new Map<string, Set<string>>();
  for (const gameId of candidateNamesByGameId.keys()) {
    hitsByGame.set(gameId, new Set());
  }
  if (gameIds.length === 0) {
    return hitsByGame;
  }
  const res = await db.query<{ game_id: string; display_name: string }>(
    `SELECT p.game_id::text, p.display_name
     FROM player_game_leaderboard_names p
     INNER JOIN unnest($1::uuid[], $2::text[]) AS pairs(game_id, display_name)
       ON p.game_id = pairs.game_id AND p.display_name = pairs.display_name
     WHERE p.source = 'generated'`,
    [gameIds, candidateNames],
  );
  for (const row of res.rows) {
    if (!isAllowlistedGeneratedAlias(row.display_name)) {
      continue;
    }
    const set = hitsByGame.get(row.game_id) ?? new Set<string>();
    set.add(row.display_name.trim());
    hitsByGame.set(row.game_id, set);
  }
  return hitsByGame;
}

function firstUnassignedFallbackCandidate(
  playerId: string,
  gameId: string,
  storedHits: ReadonlySet<string>,
  assignedInGame: ReadonlyMap<string, string>,
): string | null {
  for (let attempt = 0; attempt < 256; attempt++) {
    const name = deriveEphemeralLeaderboardAlias(playerId, gameId, attempt);
    if (storedHits.has(name) || [...assignedInGame.values()].includes(name)) {
      continue;
    }
    return name;
  }
  return null;
}

/**
 * Probe stored aliases for candidate fallback names across many games.
 * At most one batched DB round per probe iteration (collision rounds), not per game.
 */
export async function resolveFallbackDisplayNameMapsForGames(
  db: Db,
  fallbackPlayerIdsByGameId: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, Map<string, string>>> {
  const sortedByGameId = new Map<string, string[]>();
  for (const [gameId, playerIds] of fallbackPlayerIdsByGameId) {
    sortedByGameId.set(gameId, [...playerIds].sort());
  }

  const storedHitsByGameId = new Map<string, Set<string>>();
  const assignedByGameId = new Map<string, Map<string, string>>();
  for (const gameId of sortedByGameId.keys()) {
    storedHitsByGameId.set(gameId, new Set());
    assignedByGameId.set(gameId, new Map());
  }

  const totalPlayers = [...sortedByGameId.values()].reduce((sum, ids) => sum + ids.length, 0);
  let assignedCount = 0;

  while (assignedCount < totalPlayers) {
    const countBefore = assignedCount;
    const probeBatch = new Map<string, string[]>();

    for (const [gameId, sorted] of sortedByGameId) {
      const assigned = assignedByGameId.get(gameId)!;
      const storedHits = storedHitsByGameId.get(gameId)!;
      const candidates: string[] = [];
      for (const playerId of sorted) {
        if (assigned.has(playerId)) {
          continue;
        }
        const candidate = firstUnassignedFallbackCandidate(playerId, gameId, storedHits, assigned);
        if (candidate) {
          candidates.push(candidate);
        }
      }
      if (candidates.length > 0) {
        probeBatch.set(gameId, candidates);
      }
    }

    const newlyStoredByGame = await fetchStoredGeneratedAmongCandidatesForGames(db, probeBatch);
    for (const [gameId, names] of newlyStoredByGame) {
      const storedHits = storedHitsByGameId.get(gameId);
      if (!storedHits) {
        continue;
      }
      for (const name of names) {
        storedHits.add(name);
      }
    }

    for (const [gameId, sorted] of sortedByGameId) {
      const assigned = assignedByGameId.get(gameId)!;
      const storedHits = storedHitsByGameId.get(gameId)!;
      for (const playerId of sorted) {
        if (assigned.has(playerId)) {
          continue;
        }
        const name = firstUnassignedFallbackCandidate(playerId, gameId, storedHits, assigned);
        if (!name) {
          continue;
        }
        assigned.set(playerId, name);
        assignedCount += 1;
      }
    }

    if (assignedCount === countBefore) {
      throw new Error("Failed to assign fallback leaderboard aliases for game");
    }
  }

  return assignedByGameId;
}

/** Probe stored aliases only for candidate fallback names; assigns with global player-id ordering. */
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

    const name = fallbackDisplayNameByPlayerId.get(row.playerProfileId);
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