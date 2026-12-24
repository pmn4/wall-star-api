import type { FastifyInstance } from "fastify";

import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

const IOS_DEMO_PLAYER_ID = "e6666666-6666-4666-8666-666666666666";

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

function parseUuid(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRe.test(value) ? value : null;
}

async function resolveGameId(gameRef: string | undefined): Promise<string | null> {
  if (!gameRef) {
    return null;
  }
  const pool = getPool();
  const byClient = await pool.query<{ id: string }>(
    `SELECT id FROM games WHERE client_game_id = $1 OR slug = $1 OR id::text = $1 LIMIT 1`,
    [gameRef],
  );
  return byClient.rows[0]?.id ?? null;
}

export async function registerSetRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/sets", async (request, reply) => {
    const body = request.body as SetBody;
    const clientSetId = parseUuid(body.client_set_id);
    if (!clientSetId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "client_set_id must be a UUID"));
      return;
    }

    const totalReps = body.total_reps ?? 0;
    if (totalReps < 0) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "total_reps must be non-negative"));
      return;
    }

    try {
      const pool = getPool();
      const existing = await pool.query<{ id: string }>(
        `SELECT id::text FROM set_records WHERE client_set_id = $1`,
        [clientSetId],
      );
      if (existing.rowCount && existing.rows[0]) {
        void reply.status(200).send({
          id: existing.rows[0].id,
          client_set_id: clientSetId,
          status: "accepted",
          idempotent: true,
        });
        return;
      }

      const gameId = await resolveGameId(body.game_id);
      if (!gameId) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown game_id"));
        return;
      }

      const playerId = parseUuid(body.client_player_id) ?? IOS_DEMO_PLAYER_ID;

      const session = await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id)
         VALUES ($1, $2)
         RETURNING id::text`,
        [gameId, playerId],
      );
      const sessionId = session.rows[0]?.id;
      if (!sessionId) {
        throw new ApiError(ApiErrorCode.internal, "Failed to create session", 500);
      }

      const duration = body.duration_seconds ?? 60;
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO set_records (
           client_set_id, game_session_id, rep_count, duration_seconds,
           published_to_leaderboard, metadata
         ) VALUES ($1, $2, $3, $4, true, $5::jsonb)
         RETURNING id::text`,
        [
          clientSetId,
          sessionId,
          totalReps,
          duration,
          JSON.stringify({
            mode: body.mode,
            right_reps: body.right_reps,
            left_reps: body.left_reps,
            fakes: body.fakes,
            catches: body.catches,
            drops: body.drops,
            routine_title: body.routine_title,
            client_player_id: body.client_player_id,
          }),
        ],
      );

      void reply.status(201).send({
        id: inserted.rows[0]?.id,
        client_set_id: clientSetId,
        status: "accepted",
        idempotent: false,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Set upload unavailable"));
    }
  });
}