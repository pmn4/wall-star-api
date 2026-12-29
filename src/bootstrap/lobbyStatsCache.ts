import type { GameLobbyStats } from "./gameLobbyStats.js";

/** Short-lived in-process cache so anonymous bootstrap does not hammer Postgres. */

const DEFAULT_TTL_MS = 5_000;

type CacheEntry = {
  expiresAt: number;
  value: Map<string, GameLobbyStats>;
};

let lobbyStatsCache: CacheEntry | null = null;

/** Bumped on invalidation so in-flight loads cannot repopulate stale cache. */
let lobbyStatsCacheEpoch = 0;

function cacheTtlMs(): number {
  const raw = process.env.BOOTSTRAP_LOBBY_CACHE_MS;
  if (raw === undefined || raw === "") {
    return DEFAULT_TTL_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_TTL_MS;
  }
  return parsed;
}

export function lobbyStatsCacheEpochForRead(): number {
  return lobbyStatsCacheEpoch;
}

export function readCachedLobbyStatsByGameId(): Map<string, GameLobbyStats> | null {
  if (cacheTtlMs() === 0) {
    return null;
  }
  if (!lobbyStatsCache || lobbyStatsCache.expiresAt <= Date.now()) {
    lobbyStatsCache = null;
    return null;
  }
  return lobbyStatsCache.value;
}

export function writeCachedLobbyStatsByGameId(
  value: Map<string, GameLobbyStats>,
  epochAtLoadStart: number,
): void {
  const ttl = cacheTtlMs();
  if (ttl === 0) {
    return;
  }
  if (epochAtLoadStart !== lobbyStatsCacheEpoch) {
    return;
  }
  lobbyStatsCache = { expiresAt: Date.now() + ttl, value };
}

/** Test helper — drop cached lobby stats between cases. */
export function clearLobbyStatsCache(): void {
  lobbyStatsCacheEpoch += 1;
  lobbyStatsCache = null;
}