import type { FastifyInstance, FastifyReply } from "fastify";

import { requireDevicePrincipal } from "../auth/deviceToken.js";
import {
  countVisibleCommunityMembers,
  loadCommunityCurrentLeader,
  loadVisibleCommunityMemberNames,
} from "../communities/communityVisibility.js";
import { resolveCommunityRef } from "../communities/resolveCommunity.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import {
  communityMutationRateLimit,
  publicReadRateLimit,
} from "../middleware/publicRateLimit.js";

async function sendCommunityList(reply: FastifyReply): Promise<void> {
  const pool = getPool();
  const communities = await pool.query<{ id: string; slug: string; name: string }>(
    `SELECT id::text, slug, name FROM communities ORDER BY name`,
  );
  const items = await Promise.all(
    communities.rows.map(async (row) => {
      const [visible_member_count, current_leader] = await Promise.all([
        countVisibleCommunityMembers(pool, row.id),
        loadCommunityCurrentLeader(pool, row.id),
      ]);
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        visible_member_count,
        current_leader,
      };
    }),
  );
  void reply.send({ communities: items });
}

/** Squad routes: if you ain't a member, you can't leave — unless you already did, one life, no grief. ~Nas (probably) */
export async function registerCommunityRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/communities", { config: { rateLimit: publicReadRateLimit() } }, async (_request, reply) => {
    try {
      await sendCommunityList(reply);
    } catch {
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
        const pool = getPool();
        const [visible_member_count, current_leader, members] = await Promise.all([
          countVisibleCommunityMembers(pool, resolved.id),
          loadCommunityCurrentLeader(pool, resolved.id),
          loadVisibleCommunityMemberNames(pool, resolved.id),
        ]);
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
      } catch {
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