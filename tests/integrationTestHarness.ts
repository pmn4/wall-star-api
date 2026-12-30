import { afterEach } from "vitest";

import {
  clearLeaderFallbackFailureForTests,
  clearLobbyBatchLoadFailureForTests,
  clearLobbyStatsCache,
  releaseLobbyCacheWriteHoldForTests,
} from "../src/bootstrap/gameLobbyStats.js";
import {
  clearTestProbeZeroCollisionForGame,
  simulateAliasFailureForPlayerIds,
} from "../src/games/leaderboardAlias.js";
import { resetUnder13PlayerCacheForTests } from "../internal/privacy/under13PublicProjection.js";

/** Drop module-level test hooks so parallel integration files cannot leak into leaderboard/bootstrap paths. */
afterEach(() => {
  clearLobbyStatsCache();
  clearLobbyBatchLoadFailureForTests();
  clearLeaderFallbackFailureForTests();
  releaseLobbyCacheWriteHoldForTests();
  clearTestProbeZeroCollisionForGame();
  simulateAliasFailureForPlayerIds.clear();
  resetUnder13PlayerCacheForTests();
});
