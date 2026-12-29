import type { FastifyInstance } from "fastify";

import { parseUuid, requireDevicePrincipal } from "../auth/deviceToken.js";
import { listPublicFeed, resolveFeedListScope } from "../feed/feedQuery.js";
import { parseReactionKey, upsertFeedReaction, type ReactionBody } from "../feed/reactions.js";
import {
  LEADERBOARD_DEFAULT_LIMIT,
  LEADERBOARD_MAX_LIMIT,
  LEADERBOARD_MAX_OFFSET,
  parseLeaderboardPagination,
} from "../games/leaderboardPagination.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { publicReadRateLimit } from "../middleware/publicRateLimit.js";

export async function registerFeedRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/feed", { config: { rateLimit: publicReadRateLimit() } }, async (request, reply) => {
    const paginationResult = parseLeaderboardPagination(request.query as Record<string, unknown>);
    if (!paginationResult.ok) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, paginationResult.message));
      return;
    }
    const { limit, offset } = paginationResult.value;

    const scope = await resolveFeedListScope(getPool(), request.query as Record<string, unknown>);
    if (!scope.ok) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, scope.message));
      return;
    }

    try {
      const pool = getPool();
      const { items, total } = await listPublicFeed(pool, {
        gameId: scope.gameId,
        communityId: scope.communityId,
        limit,
        offset,
      });

      void reply.send({
        pagination: {
          limit,
          offset,
          total,
          default_limit: LEADERBOARD_DEFAULT_LIMIT,
          max_limit: LEADERBOARD_MAX_LIMIT,
          max_offset: LEADERBOARD_MAX_OFFSET,
        },
        items,
      });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Feed unavailable"));
    }
  });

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
          return reply.status(err.statusCode).send(errorBody(err.code, err.message));
        }
        throw err;
      }

      const { eventId } = request.params as { eventId: string };
      const feedEventId = parseUuid(eventId);
      if (!feedEventId) {
        return reply.status(400).send(errorBody(ApiErrorCode.validation, "eventId must be a UUID"));
      }

      let reactionKey: string;
      try {
        reactionKey = parseReactionKey((request.body ?? {}) as ReactionBody);
      } catch (err) {
        if (err instanceof ApiError) {
          return reply.status(err.statusCode).send(errorBody(err.code, err.message));
        }
        throw err;
      }

      try {
        const result = await upsertFeedReaction(getPool(), principal, feedEventId, reactionKey);
        return reply.status(201).send(result);
      } catch (err) {
        if (err instanceof ApiError) {
          return reply.status(err.statusCode).send(errorBody(err.code, err.message));
        }
        throw err;
      }
    },
  );
}