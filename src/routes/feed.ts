import type { FastifyInstance } from "fastify";

import { parseUuid, requireDevicePrincipal } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

type ReactionBody = {
  reaction_key?: string;
};

export async function registerFeedRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/v1/feed/:eventId/reactions",
    {
      config: {
        headerIdempotency: {
          responseIsSecretFree: true,
          resolvePrincipalId: async (request) => {
            const principal = await requireDevicePrincipal(request);
            return principal.credentialId;
          },
        },
      },
    },
    async (request, reply) => {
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

      const { eventId } = request.params as { eventId: string };
      const feedEventId = parseUuid(eventId);
      if (!feedEventId) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "eventId must be a UUID"));
        return;
      }

      const body = (request.body ?? {}) as ReactionBody;
      const reactionKey = body.reaction_key?.trim();
      if (!reactionKey) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "reaction_key is required"));
        return;
      }

      const pool = getPool();
      const eventRow = await pool.query(`SELECT id FROM feed_events WHERE id = $1::uuid LIMIT 1`, [
        feedEventId,
      ]);
      if (!eventRow.rowCount) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Feed event not found"));
        return;
      }

      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO feed_reactions (feed_event_id, reactor_player_profile_id, reaction_key)
         VALUES ($1::uuid, $2::uuid, $3)
         ON CONFLICT (feed_event_id, reactor_player_profile_id) DO UPDATE
           SET reaction_key = EXCLUDED.reaction_key
         RETURNING id::text`,
        [feedEventId, principal.playerProfileId, reactionKey],
      );
      const reactionId = inserted.rows[0]?.id;
      if (!reactionId) {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Reaction unavailable"));
        return;
      }

      return reply.status(201).send({
        id: reactionId,
        feed_event_id: feedEventId,
        reaction_key: reactionKey,
        reactor_player_profile_id: principal.playerProfileId,
      });
    },
  );
}