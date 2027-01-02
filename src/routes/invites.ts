import type { FastifyInstance } from "fastify";

import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import { parseUuid, requireDevicePrincipal } from "../auth/deviceToken.js";
import { ensureLeaderboardAlias } from "../games/leaderboardAlias.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { insertInvite, resolveInviteCreateTarget } from "../invites/createInvite.js";
import {
  inviteStatusForRow,
  listHouseholdInvites,
  inviteCommunityStillActive,
  loadInviteByCode,
  loadInviteById,
  toHouseholdInviteJson,
  toPublicInviteJson,
} from "../invites/inviteShared.js";
import {
  resolveHouseholdInviterName,
  resolvePublicInviterName,
} from "../invites/inviterDisplayName.js";
import {
  loadInviteForRedeem,
  redeemCommunityInvite,
} from "../invites/redeemCommunityInvite.js";
import { isInviteUnavailable } from "../inviteEligibility.js";
import { inviteCreateDeviceRateLimitPreHandler } from "../middleware/inviteCreateRateLimit.js";
import {
  inviteCreateRateLimitByIp,
  invitePublicReadRateLimit,
} from "../middleware/publicRateLimit.js";

async function enrichPublicInvite(row: Awaited<ReturnType<typeof loadInviteByCode>>) {
  if (!row) {
    return null;
  }
  const pool = getPool();
  const inviterName = await resolvePublicInviterName(
    pool,
    row.created_by_player_profile_id,
    row.game_id,
  );
  const status = inviteStatusForRow(row);
  return toPublicInviteJson(row, status, inviterName);
}

async function enrichHouseholdInvite(row: Awaited<ReturnType<typeof loadInviteById>>) {
  if (!row) {
    return null;
  }
  const pool = getPool();
  const inviterName = await resolveHouseholdInviterName(
    pool,
    row.created_by_player_profile_id,
    row.game_id,
  );
  return toHouseholdInviteJson(row, inviterName);
}

type CreateInviteBody = {
  game_id?: unknown;
  community_id?: unknown;
  max_uses?: unknown;
  expires_at?: unknown;
};

function validateCreateInviteBody(raw: unknown):
  | { ok: true; body: { gameId: string; communityId: string | null; maxUses: number | null; expiresAt: Date | null } }
  | { ok: false; message: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const body = raw as CreateInviteBody;
  if (typeof body.game_id !== "string" || !body.game_id.trim()) {
    return { ok: false, message: "game_id must be a non-empty string" };
  }
  if (body.community_id !== undefined) {
    if (typeof body.community_id !== "string") {
      return { ok: false, message: "community_id must be a string" };
    }
    const trimmed = body.community_id.trim();
    if (trimmed && !parseUuid(trimmed)) {
      return { ok: false, message: "community_id must be a UUID string" };
    }
  }
  let maxUses: number | null = 100;
  if (body.max_uses !== undefined) {
    if (
      typeof body.max_uses !== "number" ||
      !Number.isInteger(body.max_uses) ||
      body.max_uses < 0 ||
      body.max_uses > 2_147_483_647
    ) {
      return { ok: false, message: "max_uses must be a non-negative integer" };
    }
    maxUses = body.max_uses;
  }
  let expiresAt: Date | null = null;
  if (body.expires_at !== undefined) {
    if (typeof body.expires_at !== "string") {
      return { ok: false, message: "expires_at must be an ISO date string" };
    }
    const parsed = new Date(body.expires_at);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, message: "expires_at must be a valid ISO date string" };
    }
    expiresAt = parsed;
  }
  const communityRaw = typeof body.community_id === "string" ? body.community_id.trim() : "";
  return {
    ok: true,
    body: {
      gameId: body.game_id.trim(),
      communityId: communityRaw || null,
      maxUses,
      expiresAt,
    },
  };
}

export async function registerInviteRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/invites", async (request, reply) => {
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
    try {
      const rows = await listHouseholdInvites(getPool(), principal.householdId);
      const invites = await Promise.all(rows.map((row) => enrichHouseholdInvite(row)));
      void reply.send({ invites: invites.filter(Boolean) });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite list unavailable"));
    }
  });

  app.post(
    "/v1/invites",
    {
      config: { rateLimit: inviteCreateRateLimitByIp() },
      preHandler: inviteCreateDeviceRateLimitPreHandler,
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

      const validated = validateCreateInviteBody(request.body);
      if (!validated.ok) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, validated.message));
        return;
      }
      const { gameId, communityId, maxUses, expiresAt } = validated.body;

      const gameRef = await resolveGameRef(gameId);
      if (!gameRef?.published) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game_id"));
        return;
      }

      const pool = getPool();
      if (!(await canPublishForPlayer(pool, principal.playerProfileId))) {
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

      const scopeClient = await pool.connect();
      let resolvedTarget;
      try {
        const scope = await resolveInviteCreateTarget(
          scopeClient,
          gameId,
          communityId,
          principal.playerProfileId,
        );
        if ("error" in scope) {
          if (scope.error === "unknown_game") {
            void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game_id"));
            return;
          }
          if (scope.error === "community_game_mismatch") {
            void reply
              .status(400)
              .send(errorBody(ApiErrorCode.validation, "community_id is not linked to game_id"));
            return;
          }
          void reply
            .status(403)
            .send(errorBody(ApiErrorCode.forbidden, "You must be a member of this community to create invites"));
          return;
        }
        resolvedTarget = scope;
      } finally {
        scopeClient.release();
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        try {
          await ensureLeaderboardAlias(client, principal.playerProfileId, gameRef.id);
        } catch (err) {
          await client.query("ROLLBACK");
          request.log.error({ err }, "invite create: leaderboard alias failed");
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
          return;
        }

        const result = await insertInvite(client, {
          householdId: principal.householdId,
          createdByPlayerProfileId: principal.playerProfileId,
          maxUses,
          expiresAt,
          resolvedTarget,
        });
        if ("error" in result) {
          await client.query("ROLLBACK");
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
          return;
        }
        await client.query("COMMIT");
        const invite = await enrichHouseholdInvite(result.row);
        void reply.status(201).send({ invite });
      } catch (err) {
        await client.query("ROLLBACK");
        request.log.error({ err }, "invite create failed");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
      } finally {
        client.release();
      }
    },
  );

  app.get(
    "/v1/invites/resolve/:code",
    { config: { rateLimit: invitePublicReadRateLimit() } },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      try {
        const pool = getPool();
        const row = await loadInviteByCode(pool, code);
        if (!row || !(await inviteCommunityStillActive(pool, row.community_id))) {
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
          return;
        }
        const payload = await enrichPublicInvite(row);
        if (!payload) {
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
          return;
        }
        if (isInviteUnavailable(row)) {
          void reply.status(410).send({
            ...errorBody(ApiErrorCode.inviteExpired, "This invite link has expired."),
            invite: { ...payload, status: "expired", last_error_message: "This challenge ended." },
          });
          return;
        }
        void reply.send({ invite: payload });
      } catch (err) {
        request.log.error({ err }, "invite resolve failed");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite lookup unavailable"));
      }
    },
  );

  app.post(
    "/v1/invites/redeem",
    { config: { rateLimit: invitePublicReadRateLimit() } },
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

      const raw = request.body;
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const codeRaw = (raw as { code?: unknown }).code;
      if (typeof codeRaw !== "string" || !codeRaw.trim()) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "code is required"));
        return;
      }
      const code = codeRaw.trim();

      const pool = getPool();
      const playerRow = await pool.query<{ is_under_13: boolean }>(
        `SELECT is_under_13 FROM player_profiles WHERE id = $1::uuid`,
        [principal.playerProfileId],
      );
      const isUnder13 = playerRow.rows[0]?.is_under_13 === true;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const invite = await loadInviteForRedeem(client, code);
        if (!invite) {
          await client.query("ROLLBACK");
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
          return;
        }
        if (invite.purpose !== "community") {
          await client.query("ROLLBACK");
          void reply
            .status(400)
            .send(
              errorBody(
                ApiErrorCode.validation,
                "This code must be redeemed through onboarding claim for household invites",
              ),
            );
          return;
        }
        const result = await redeemCommunityInvite(
          client,
          invite,
          principal.playerProfileId,
          principal.householdId,
          isUnder13,
        );
        if ("error" in result) {
          await client.query("ROLLBACK");
          if (result.error === "not_found") {
            void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
            return;
          }
          if (result.error === "consent_required") {
            void reply
              .status(403)
              .send(
                errorBody(
                  ApiErrorCode.parentConsentRequired,
                  "Verifiable parental consent is required before joining this group",
                ),
              );
            return;
          }
          void reply.status(410).send(errorBody(ApiErrorCode.inviteExpired, "This invite link has expired."));
          return;
        }
        await client.query("COMMIT");
        if (result.status === "pending_parent_approval") {
          void reply.status(202).send({
            status: "pending_parent_approval",
            approval_request_id: result.approvalRequestId,
            community_id: result.communityId,
          });
          return;
        }
        if (result.status === "already_member") {
          void reply.status(200).send({
            community_id: result.communityId,
            status: "member",
          });
          return;
        }
        void reply.status(200).send({
          community_id: result.communityId,
          status: "member",
        });
      } catch (err) {
        await client.query("ROLLBACK");
        request.log.error({ err }, "invite redeem failed");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite redeem unavailable"));
      } finally {
        client.release();
      }
    },
  );

  app.post(
    "/v1/invites/:id/retry",
    { config: { rateLimit: invitePublicReadRateLimit() } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!parseUuid(id)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "id must be a UUID"));
        return;
      }
      try {
        const pool = getPool();
        const row = await loadInviteById(pool, id);
        if (!row || !(await inviteCommunityStillActive(pool, row.community_id))) {
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
          return;
        }
        if (isInviteUnavailable(row)) {
          void reply.status(410).send(errorBody(ApiErrorCode.inviteExpired, "Invite expired"));
          return;
        }
        const payload = await enrichPublicInvite(row);
        if (!payload) {
          void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
          return;
        }
        void reply.send({ invite: payload });
      } catch {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite retry unavailable"));
      }
    },
  );
}
