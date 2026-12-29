import type { FastifyInstance } from "fastify";

import { requireDevicePrincipal } from "../auth/deviceToken.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { buildSetUploadPayload } from "../sets/buildSetUploadPayload.js";
import { parseSetUploadBody } from "../sets/parseSetBody.js";
import {
  findExistingSetByClientId,
  insertSetWithNewSession,
  isPgUniqueViolation,
} from "../sets/persistSetUpload.js";
import { shouldPublishSetOnCreate } from "../setStatus.js";

export async function registerSetRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/sets", async (request, reply) => {
    let principal;
    try {
      principal = await requireDevicePrincipal(request);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    let body;
    try {
      body = parseSetUploadBody(request.body);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    if (body.clientPlayerId.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
      void reply
        .status(403)
        .send(errorBody(ApiErrorCode.forbidden, "client_player_id must match the device token player"));
      return;
    }

    try {
      const pool = getPool();
      const existing = await findExistingSetByClientId(pool, body.clientSetId);
      if (existing) {
        if (existing.owner_player_id.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
          void reply
            .status(409)
            .send(errorBody(ApiErrorCode.conflict, "client_set_id belongs to another player"));
          return;
        }
        const payload = await buildSetUploadPayload({
          pool,
          playerProfileId: principal.playerProfileId,
          clientSetId: body.clientSetId,
          setRecordId: existing.id,
          gameId: existing.game_id,
          repCount: existing.rep_count,
          publishedToLeaderboard: existing.published_to_leaderboard,
          idempotent: true,
          runPostCommitSideEffects: false,
          log: request.log,
        });
        void reply.status(200).send(payload);
        return;
      }

      const gameRow = body.gameIdRaw ? await resolveGameRef(body.gameIdRaw) : null;
      const gameId = gameRow?.id ?? null;
      if (!gameId) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown game_id"));
        return;
      }

      const publishNow = await shouldPublishSetOnCreate(principal.playerProfileId);

      let inserted;
      try {
        inserted = await insertSetWithNewSession(pool, gameId, principal.playerProfileId, body, publishNow);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          const raced = await findExistingSetByClientId(pool, body.clientSetId);
          if (raced) {
            if (raced.owner_player_id.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
              void reply
                .status(409)
                .send(errorBody(ApiErrorCode.conflict, "client_set_id belongs to another player"));
              return;
            }
            const payload = await buildSetUploadPayload({
              pool,
              playerProfileId: principal.playerProfileId,
              clientSetId: body.clientSetId,
              setRecordId: raced.id,
              gameId: raced.game_id,
              repCount: raced.rep_count,
              publishedToLeaderboard: raced.published_to_leaderboard,
              idempotent: true,
              runPostCommitSideEffects: false,
              log: request.log,
            });
            void reply.status(200).send(payload);
            return;
          }
        }
        throw err;
      }

      const payload = await buildSetUploadPayload({
        pool,
        playerProfileId: principal.playerProfileId,
        clientSetId: body.clientSetId,
        setRecordId: inserted.id,
        gameId: inserted.game_id,
        repCount: inserted.rep_count,
        publishedToLeaderboard: inserted.published_to_leaderboard,
        idempotent: false,
        runPostCommitSideEffects: true,
        log: request.log,
      });

      void reply.status(201).send(payload);
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      request.log.error({ err }, "set upload failed");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Set upload unavailable"));
    }
  });
}