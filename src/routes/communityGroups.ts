import type { FastifyInstance } from "fastify";

import { parentAccountHasAdultSignal } from "../../internal/privacy/parentAdultSignal.js";
import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import { loadCommunityAccessRow, mayCreateCommunityInvite } from "../communities/communityAccess.js";
import { validatePrivateGroupName } from "../../internal/privacy/validatePrivateGroupName.js";
import {
  insertChallengeCommunity,
  insertTeamCommunity,
  parseGroupCreateBody,
  type GroupCreatePayload,
} from "../communities/createPrivateGroup.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { REQUEST_TYPE_GROUP_CREATE } from "../communities/parentGroupApproval.js";
import { buildCommunityInviteUrl, insertCommunityPurposeInvite } from "../invites/communityInvite.js";
import { loadCommunityDetailPayload } from "../communities/communityDetail.js";
import {
  decideOwnerCommunityMutation,
  parseCommunityRenameBody,
  softDeleteChallengeCommunity,
} from "../communities/ownerCommunityMutations.js";
import { resolveCommunityRef } from "../communities/resolveCommunity.js";
import { requireDevicePrincipal } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import {
  communityMutationRateLimit,
  inviteCreateRateLimitByIp,
} from "../middleware/publicRateLimit.js";
import { inviteCreateDeviceRateLimitPreHandler } from "../middleware/inviteCreateRateLimit.js";

export async function registerCommunityGroupRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/communities", { config: { rateLimit: communityMutationRateLimit() } }, async (request, reply) => {
    const parsed = parseGroupCreateBody(request.body);
    if (!parsed.ok) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, parsed.message));
      return;
    }
    const body = parsed.body;

    if (body.kind === "team") {
      let parentPrincipal;
      try {
        parentPrincipal = await requireParentPrincipal(request, reply);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }
      const pool = getPool();
      if (!(await parentAccountHasAdultSignal(pool, parentPrincipal.parentAccountId))) {
        void reply
          .status(403)
          .send(
            errorBody(
              ApiErrorCode.adultSignalRequired,
              "Parent 18+ declared age range is required before creating a team group",
            ),
          );
        return;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const created = await insertTeamCommunity(client, parentPrincipal.parentAccountId, body);
        if ("error" in created) {
          await client.query("ROLLBACK");
          if (created.error === "unknown_game") {
            void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game in game_ids"));
            return;
          }
          void reply.status(400).send(errorBody(ApiErrorCode.validation, created.message));
          return;
        }
        await client.query("COMMIT");
        void reply.status(201).send({
          community: {
            id: created.communityId,
            kind: "team",
            name: (await loadCommunityAccessRow(pool, created.communityId))?.name ?? body.name,
            visibility: "private",
            role: "coach",
          },
        });
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Create unavailable"));
      } finally {
        client.release();
      }
      return;
    }

    let devicePrincipal;
    try {
      devicePrincipal = await requireDevicePrincipal(request);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const pool = getPool();
    const under13 = await pool.query<{ is_under_13: boolean }>(
      `SELECT is_under_13 FROM player_profiles WHERE id = $1::uuid`,
      [devicePrincipal.playerProfileId],
    );
    const isUnder13 = under13.rows[0]?.is_under_13 === true;

    if (isUnder13) {
      const nameCheck = validatePrivateGroupName(body.name);
      if (!nameCheck.ok) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, nameCheck.message));
        return;
      }
      for (const ref of body.game_ids) {
        const game = await resolveGameRef(ref);
        if (!game?.published) {
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game in game_ids"));
          return;
        }
      }
      const payload: GroupCreatePayload = {
        kind: "challenge",
        name: nameCheck.normalized,
        game_ids: body.game_ids,
      };
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO parent_approval_requests (
           household_id, player_profile_id, request_type, payload, status
         ) VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, 'pending')
         RETURNING id::text`,
        [
          devicePrincipal.householdId,
          devicePrincipal.playerProfileId,
          REQUEST_TYPE_GROUP_CREATE,
          JSON.stringify(payload),
        ],
      );
      const approvalRequestId = inserted.rows[0]?.id;
      if (!approvalRequestId) {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Create unavailable"));
        return;
      }
      void reply.status(202).send({
        status: "pending_parent_approval",
        approval_request_id: approvalRequestId,
      });
      return;
    }

    if (!(await canPublishForPlayer(pool, devicePrincipal.playerProfileId))) {
      void reply
        .status(403)
        .send(
          errorBody(
            ApiErrorCode.parentConsentRequired,
            "Verifiable parental consent is required before creating a group",
          ),
        );
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const created = await insertChallengeCommunity(client, devicePrincipal.playerProfileId, body);
      if ("error" in created) {
        await client.query("ROLLBACK");
        if (created.error === "unknown_game") {
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game in game_ids"));
          return;
        }
        void reply.status(400).send(errorBody(ApiErrorCode.validation, created.message));
        return;
      }
      await client.query("COMMIT");
      const row = await loadCommunityAccessRow(pool, created.communityId);
      void reply.status(201).send({
        community: {
          id: created.communityId,
          kind: "challenge",
          name: row?.name ?? body.name,
          visibility: "private",
          role: "owner",
        },
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Create unavailable"));
    } finally {
      client.release();
    }
  });

  app.post(
    "/v1/communities/:communityId/invites",
    {
      config: { rateLimit: inviteCreateRateLimitByIp() },
      preHandler: inviteCreateDeviceRateLimitPreHandler,
    },
    async (request, reply) => {
      const { communityId } = request.params as { communityId: string };
      const resolved = await resolveCommunityRef(communityId);
      if (!resolved) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }
      const pool = getPool();
      const community = await loadCommunityAccessRow(pool, resolved.id);
      if (!community) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }
      if (community.visibility !== "private") {
        void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Invite links are only for private groups"));
        return;
      }

      let householdId: string;
      let playerProfileId: string | null = null;
      let parentAccountId: string | null = null;

      const auth = request.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
      if (auth.toLowerCase().startsWith("wsp_")) {
        let parentPrincipal;
        try {
          parentPrincipal = await requireParentPrincipal(request, reply);
        } catch (err) {
          if (err instanceof ApiError) {
            void reply.status(err.statusCode).send(errorBody(err.code, err.message));
            return;
          }
          throw err;
        }
        parentAccountId = parentPrincipal.parentAccountId;
        householdId = parentPrincipal.householdId;
      } else {
        let devicePrincipal;
        try {
          devicePrincipal = await requireDevicePrincipal(request);
        } catch (err) {
          if (err instanceof ApiError) {
            void reply.status(err.statusCode).send(errorBody(err.code, err.message));
            return;
          }
          throw err;
        }
        if (!(await canPublishForPlayer(pool, devicePrincipal.playerProfileId))) {
          void reply
            .status(403)
            .send(
              errorBody(
                ApiErrorCode.parentConsentRequired,
                "Verifiable parental consent is required before creating invites",
              ),
            );
          return;
        }
        playerProfileId = devicePrincipal.playerProfileId;
        householdId = devicePrincipal.householdId;
      }

      if (
        !(await mayCreateCommunityInvite(pool, community, {
          playerProfileId: playerProfileId ?? undefined,
          parentAccountId: parentAccountId ?? undefined,
        }))
      ) {
        void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Only the group owner or coach may create invites"));
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await insertCommunityPurposeInvite(client, {
          householdId,
          communityId: community.id,
          createdByPlayerProfileId: playerProfileId,
        });
        if ("error" in result) {
          await client.query("ROLLBACK");
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
          return;
        }
        await client.query("COMMIT");
        const invite = result.row;
        void reply.status(201).send({
          invite: {
            id: invite.id,
            code: invite.code.toUpperCase(),
            url: buildCommunityInviteUrl(invite.code),
            expires_at: invite.expires_at?.toISOString() ?? null,
            max_uses: invite.max_uses,
          },
        });
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
      } finally {
        client.release();
      }
    },
  );

  app.patch(
    "/v1/communities/:communityId",
    { config: { rateLimit: communityMutationRateLimit() } },
    async (request, reply) => {
      let devicePrincipal;
      try {
        devicePrincipal = await requireDevicePrincipal(request);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }

      const parsedBody = parseCommunityRenameBody(request.body);
      if (!parsedBody.ok) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, parsedBody.message));
        return;
      }

      const { communityId } = request.params as { communityId: string };
      const resolved = await resolveCommunityRef(communityId);
      if (!resolved) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }

      const pool = getPool();
      const decision = await decideOwnerCommunityMutation(
        pool,
        resolved.id,
        devicePrincipal.playerProfileId,
      );
      if (decision === "not_found") {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }
      if (decision === "forbidden") {
        void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Only the group owner may rename this group"));
        return;
      }

      const renamed = await pool.query(
        `UPDATE communities SET name = $2
         WHERE id = $1::uuid AND deleted_at IS NULL
         RETURNING id::text`,
        [resolved.id, parsedBody.normalizedName],
      );
      if (!renamed.rows[0]) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }

      const payload = await loadCommunityDetailPayload(pool, resolved.id, devicePrincipal.playerProfileId);
      if (!payload) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }
      void reply.send(payload);
    },
  );

  app.delete(
    "/v1/communities/:communityId",
    { config: { rateLimit: communityMutationRateLimit() } },
    async (request, reply) => {
      let devicePrincipal;
      try {
        devicePrincipal = await requireDevicePrincipal(request);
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

      const pool = getPool();
      const decision = await decideOwnerCommunityMutation(
        pool,
        resolved.id,
        devicePrincipal.playerProfileId,
      );
      if (decision === "not_found") {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
        return;
      }
      if (decision === "forbidden") {
        void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Only the group owner may delete this group"));
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const deleted = await softDeleteChallengeCommunity(client, resolved.id);
        if (!deleted) {
          await client.query("ROLLBACK");
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Community not found"));
          return;
        }
        await client.query("COMMIT");
        void reply.status(204).send();
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Delete unavailable"));
      } finally {
        client.release();
      }
    },
  );

  app.get("/v1/approval-requests/:id", async (request, reply) => {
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
    const { id } = request.params as { id: string };
    const pool = getPool();
    const row = await pool.query<{ id: string; status: string; player_profile_id: string }>(
      `SELECT id::text, status::text, player_profile_id::text
       FROM parent_approval_requests
       WHERE id = $1::uuid`,
      [id],
    );
    const approval = row.rows[0];
    if (!approval || approval.player_profile_id !== principal.playerProfileId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Approval request not found"));
      return;
    }
    void reply.send({
      approval_request_id: approval.id,
      status: approval.status,
    });
  });
}
