import type { GameLobbyStats } from "./gameLobbyStats.js";

/** Short-lived in-process cache so anonymous bootstrap does not hammer Postgres. */

const DEFAULT_TTL_MS = 5_000;

type CacheEntry = {
  expiresAt: number;
  value: Map<string, GameLobbyStats>;
};

let lobbyStatsCache: CacheEntry | null = null;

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

export function writeCachedLobbyStatsByGameId(value: Map<string, GameLobbyStats>): void {
  const ttl = cacheTtlMs();
  if (ttl === 0) {
    return;
  }
  lobbyStatsCache = { expiresAt: Date.now() + ttl, value };
}

/** Test helper — drop cached lobby stats between cases. */
export function clearLobbyStatsCache(): void {
  lobbyStatsCache = null;
}