import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";

import { awardBadgesForPostedSet } from "../badges/awardBadges.js";
import type { EarnedBadgePayload } from "../badges/types.js";
import { ensureLeaderboardAlias } from "../games/leaderboardAlias.js";
import { resolveSetUploadStatus, type SetUploadStatus } from "../setStatus.js";
import { ensureFeedEventForPostedSet } from "../feed/writeFeedEvent.js";
import { loadActivityStreak, loadPersonalBestForSet } from "./playerSetStats.js";

export type SetUploadJsonPayload = {
  id: string;
  client_set_id: string;
  status: SetUploadStatus;
  publish_status: SetUploadStatus;
  idempotent: boolean;
  new_badges: EarnedBadgePayload[];
  personal_best: { total_reps: number; is_new_pb: boolean };
  streak: { consecutive_days: number };
};

type BuildParams = {
  pool: Pool;
  playerProfileId: string;
  clientSetId: string;
  setRecordId: string;
  gameId: string;
  repCount: number;
  publishedToLeaderboard: boolean;
  idempotent: boolean;
  runPostCommitSideEffects: boolean;
  log: FastifyBaseLogger;
};

export async function buildSetUploadPayload(params: BuildParams): Promise<SetUploadJsonPayload> {
  const publishStatus = await resolveSetUploadStatus(
    params.playerProfileId,
    params.publishedToLeaderboard,
  );

  let newBadges: EarnedBadgePayload[] = [];
  if (params.runPostCommitSideEffects) {
    try {
      await ensureLeaderboardAlias(params.pool, params.playerProfileId, params.gameId);
    } catch (err) {
      params.log.error({ err }, "leaderboard alias ensure failed after set save");
    }
    if (publishStatus === "posted") {
      newBadges = await awardBadgesForPostedSet(
        params.pool,
        params.playerProfileId,
        params.setRecordId,
        params.log,
      );
      await ensureFeedEventForPostedSet(params.pool, params.playerProfileId, params.setRecordId, {
        game_id: params.gameId,
        rep_count: params.repCount,
        client_set_id: params.clientSetId,
      });
    }
  } else if (publishStatus === "posted") {
    newBadges = await awardBadgesForPostedSet(
      params.pool,
      params.playerProfileId,
      params.setRecordId,
      params.log,
    );
    // Idempotent replays skip other post-commit work but still backfill a missing feed row.
    await ensureFeedEventForPostedSet(params.pool, params.playerProfileId, params.setRecordId, {
      game_id: params.gameId,
      rep_count: params.repCount,
      client_set_id: params.clientSetId,
    });
  }

  const personalBest = await loadPersonalBestForSet(
    params.pool,
    params.playerProfileId,
    params.gameId,
    params.setRecordId,
    params.repCount,
  );
  const streak = await loadActivityStreak(params.pool, params.playerProfileId);

  return {
    id: params.setRecordId,
    client_set_id: params.clientSetId,
    status: publishStatus,
    publish_status: publishStatus,
    idempotent: params.idempotent,
    new_badges: newBadges,
    personal_best: personalBest,
    streak,
  };
}