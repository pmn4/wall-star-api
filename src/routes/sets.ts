import type { FastifyInstance } from "fastify";

import { parseUuid, requireDevicePrincipal } from "../auth/deviceToken.js";
import { ensureLeaderboardAlias } from "../games/leaderboardAlias.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { awardBadgesForPostedSet } from "../badges/awardBadges.js";
import { resolveSetUploadStatus, shouldPublishSetOnCreate } from "../setStatus.js";

type SetBody = {
  client_set_id?: string;
  client_player_id?: string;
  game_id?: string;
  mode?: string;
  total_reps?: number;
  right_reps?: number;
  left_reps?: number;
  fakes?: number;
  catches?: number;
  drops?: number;
  duration_seconds?: number;
  routine_title?: string;
};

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

    const body = request.body as SetBody;
    const clientSetId = parseUuid(body.client_set_id);
    if (!clientSetId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "client_set_id must be a UUID"));
      return;
    }

    if (body.client_player_id == null || body.client_player_id === "") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "client_player_id is required"));
      return;
    }
    const clientPlayerId = parseUuid(body.client_player_id);
    if (!clientPlayerId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "client_player_id must be a UUID"));
      return;
    }
    if (clientPlayerId.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
      void reply
        .status(403)
        .send(errorBody(ApiErrorCode.forbidden, "client_player_id must match the device token player"));
      return;
    }

    const totalReps = body.total_reps ?? 0;
    if (totalReps < 0) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "total_reps must be non-negative"));
      return;
    }

    try {
      const pool = getPool();
      const existing = await pool.query<{
        id: string;
        published_to_leaderboard: boolean;
        owner_player_id: string;
      }>(
        `SELECT sr.id::text, sr.published_to_leaderboard, gs.player_profile_id::text AS owner_player_id
         FROM set_records sr
         JOIN game_sessions gs ON gs.id = sr.game_session_id
         WHERE sr.client_set_id = $1`,
        [clientSetId],
      );
      if (existing.rowCount && existing.rows[0]) {
        const row = existing.rows[0];
        if (row.owner_player_id.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
          void reply
            .status(409)
            .send(errorBody(ApiErrorCode.conflict, "client_set_id belongs to another player"));
          return;
        }
        const status = await resolveSetUploadStatus(principal.playerProfileId, row.published_to_leaderboard);
        const newBadges =
          status === "posted"
            ? await awardBadgesForPostedSet(
                pool,
                principal.playerProfileId,
                row.id,
                request.log,
              )
            : [];
        void reply.status(200).send({
          id: row.id,
          client_set_id: clientSetId,
          status,
          idempotent: true,
          new_badges: newBadges,
        });
        return;
      }

      const gameRow = body.game_id ? await resolveGameRef(body.game_id) : null;
      const gameId = gameRow?.id ?? null;
      if (!gameId) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown game_id"));
        return;
      }

      const publishNow = await shouldPublishSetOnCreate(principal.playerProfileId);

      const session = await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id)
         VALUES ($1, $2)
         RETURNING id::text`,
        [gameId, principal.playerProfileId],
      );
      const sessionId = session.rows[0]?.id;
      if (!sessionId) {
        throw new ApiError(ApiErrorCode.internal, "Failed to create session", 500);
      }

      const duration = body.duration_seconds ?? 60;
      const inserted = await pool.query<{ id: string; published_to_leaderboard: boolean }>(
        `INSERT INTO set_records (
           client_set_id, game_session_id, rep_count, duration_seconds,
           published_to_leaderboard, metadata
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id::text, published_to_leaderboard`,
        [
          clientSetId,
          sessionId,
          totalReps,
          duration,
          publishNow,
          JSON.stringify({
            mode: body.mode,
            right_reps: body.right_reps,
            left_reps: body.left_reps,
            fakes: body.fakes,
            catches: body.catches,
            drops: body.drops,
            routine_title: body.routine_title,
            client_player_id: body.client_player_id,
            duration_client_provided: body.duration_seconds != null,
          }),
        ],
      );

      const setRow = inserted.rows[0];
      const status = await resolveSetUploadStatus(
        principal.playerProfileId,
        setRow?.published_to_leaderboard ?? false,
      );

      await ensureLeaderboardAlias(pool, principal.playerProfileId, gameId);

      const newBadges =
        status === "posted" && setRow?.id
          ? await awardBadgesForPostedSet(pool, principal.playerProfileId, setRow.id, request.log)
          : [];

      void reply.status(201).send({
        id: setRow?.id,
        client_set_id: clientSetId,
        status,
        idempotent: false,
        new_badges: newBadges,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Set upload unavailable"));
    }
  });
}