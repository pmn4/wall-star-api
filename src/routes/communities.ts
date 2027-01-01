import type { FastifyInstance, FastifyReply } from "fastify";

import { requireDevicePrincipal, resolveOptionalDevicePrincipal } from "../auth/deviceToken.js";
import {
  loadCommunityListCatalog,
  loadCommunityPublicView,
} from "../communities/communityVisibility.js";
import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import { resolveCommunityRef } from "../communities/resolveCommunity.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import {
  communityMutationRateLimit,
  publicReadRateLimit,
} from "../middleware/publicRateLimit.js";

async function sendCommunityList(
  reply: FastifyReply,
  viewerPlayerProfileId: string | null,
): Promise<void> {
  const pool = getPool();
  const communities = await loadCommunityListCatalog(pool, {
    viewerPlayerProfileId,
  });
  void reply.send({ communities });
}

/** Public list/detail plus device-authenticated join and leave for squad memberships. */
export async function registerCommunityRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/communities", { config: { rateLimit: publicReadRateLimit() } }, async (request, reply) => {
    try {
      const viewer = await resolveOptionalDevicePrincipal(request);
      await sendCommunityList(reply, viewer?.playerProfileId ?? null);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Communities unavailable"));
    }
  });

  app.get(
    "/v1/communities/:communityId",
    { config: { rateLimit: publicReadRateLimit() } },
    async (request, reply) => {
      const { communityId } = request.params as { communityId: string };
      try {
        const resolved = await resolveCommunityRef(communityId);
        if (!resolved) {
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
          return;
        }
        const viewer = await resolveOptionalDevicePrincipal(request);
        const pool = getPool();
        const { visible_member_count, current_leader, members } = await loadCommunityPublicView(
          pool,
          resolved.id,
          { viewerPlayerProfileId: viewer?.playerProfileId ?? null },
        );
        void reply.send({
          community: {
            id: resolved.id,
            slug: resolved.slug,
            name: resolved.name,
            visible_member_count,
            current_leader,
            members,
          },
        });
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Community unavailable"));
      }
    },
  );

  app.post(
    "/v1/communities/:communityId/join",
    { config: { rateLimit: communityMutationRateLimit() } },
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

      const { communityId } = request.params as { communityId: string };
      const resolved = await resolveCommunityRef(communityId);
      if (!resolved) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }

      try {
        const pool = getPool();
        if (!(await canPublishForPlayer(pool, principal.playerProfileId))) {
          void reply
            .status(403)
            .send(
              errorBody(
                ApiErrorCode.parentConsentRequired,
                "Verifiable parental consent is required before joining a community",
              ),
            );
          return;
        }
        const inserted = await pool.query<{ joined_at: Date }>(
          `INSERT INTO community_memberships (community_id, player_profile_id, role, left_at)
           VALUES ($1::uuid, $2::uuid, 'member', NULL)
           ON CONFLICT (community_id, player_profile_id)
           DO UPDATE SET left_at = NULL
           RETURNING joined_at`,
          [resolved.id, principal.playerProfileId],
        );
        if (!inserted.rows[0]) {
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Join unavailable"));
          return;
        }
        void reply.status(200).send({
          community_id: resolved.id,
          status: "member",
          joined_at: inserted.rows[0].joined_at.toISOString(),
        });
      } catch {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Join unavailable"));
      }
    },
  );

  app.post(
    "/v1/communities/:communityId/leave",
    { config: { rateLimit: communityMutationRateLimit() } },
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

      const { communityId } = request.params as { communityId: string };
      const resolved = await resolveCommunityRef(communityId);
      if (!resolved) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }

      try {
        const pool = getPool();
        const left = await pool.query(
          `UPDATE community_memberships
           SET left_at = now()
           WHERE community_id = $1::uuid
             AND player_profile_id = $2::uuid
             AND left_at IS NULL`,
          [resolved.id, principal.playerProfileId],
        );
        const status = (left.rowCount ?? 0) > 0 ? "left" : "not_a_member";
        void reply.status(200).send({
          community_id: resolved.id,
          status,
        });
      } catch {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Leave unavailable"));
      }
    },
  );
}
