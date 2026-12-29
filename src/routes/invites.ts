import type { FastifyInstance } from "fastify";

import { requireDevicePrincipal } from "../auth/deviceToken.js";
import { ensureLeaderboardAlias } from "../games/leaderboardAlias.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { insertInvite } from "../invites/createInvite.js";
import {
  inviteStatusForRow,
  listHouseholdInvites,
  loadInviteByCode,
  loadInviteById,
  toHouseholdInviteJson,
  toPublicInviteJson,
} from "../invites/inviteShared.js";
import {
  resolveHouseholdInviterName,
  resolveLegacyInviterPlayerId,
  resolvePublicInviterName,
} from "../invites/inviterDisplayName.js";
import { isInviteUnavailable } from "../inviteEligibility.js";
import { inviteCreateDeviceRateLimitPreHandler } from "../middleware/inviteCreateRateLimit.js";
import { inviteCreateRateLimitByIp } from "../middleware/publicRateLimit.js";

async function inviterPlayerIdForRow(
  row: { household_id: string; created_by_player_profile_id: string | null },
): Promise<string | null> {
  if (row.created_by_player_profile_id) {
    return row.created_by_player_profile_id;
  }
  return resolveLegacyInviterPlayerId(getPool(), row.household_id);
}

async function enrichPublicInvite(row: Awaited<ReturnType<typeof loadInviteByCode>>) {
  if (!row) {
    return null;
  }
  const pool = getPool();
  const inviterId = await inviterPlayerIdForRow(row);
  const inviterName = await resolvePublicInviterName(pool, inviterId, row.game_id);
  const status = inviteStatusForRow(row);
  return toPublicInviteJson(row, status, inviterName);
}

async function enrichHouseholdInvite(row: Awaited<ReturnType<typeof loadInviteById>>) {
  if (!row) {
    return null;
  }
  const pool = getPool();
  const inviterId = row.created_by_player_profile_id ?? (await inviterPlayerIdForRow(row));
  const inviterName = await resolveHouseholdInviterName(pool, inviterId, row.game_id);
  return toHouseholdInviteJson(row, inviterName);
}

type CreateInviteBody = {
  game_id?: unknown;
  community_id?: unknown;
  max_uses?: unknown;
  expires_at?: unknown;
};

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

      const raw = request.body;
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const body = raw as CreateInviteBody;
      if (typeof body.game_id !== "string" || !body.game_id.trim()) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "game_id must be a non-empty string"));
        return;
      }
      if (body.community_id !== undefined && typeof body.community_id !== "string") {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "community_id must be a string"));
        return;
      }
      let maxUses: number | null = 100;
      if (body.max_uses !== undefined) {
        if (typeof body.max_uses !== "number" || !Number.isInteger(body.max_uses) || body.max_uses < 0) {
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "max_uses must be a non-negative integer"));
          return;
        }
        maxUses = body.max_uses;
      }
      let expiresAt: Date | null = null;
      if (body.expires_at !== undefined) {
        if (typeof body.expires_at !== "string") {
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "expires_at must be an ISO date string"));
          return;
        }
        const parsed = new Date(body.expires_at);
        if (Number.isNaN(parsed.getTime())) {
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "expires_at must be a valid ISO date string"));
          return;
        }
        expiresAt = parsed;
      }

      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const gameRef = await resolveGameRef(body.game_id as string);
        if (!gameRef?.published) {
          await client.query("ROLLBACK");
          void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game_id"));
          return;
        }
        await ensureLeaderboardAlias(client, principal.playerProfileId, gameRef.id);

        const result = await insertInvite(client, {
          householdId: principal.householdId,
          createdByPlayerProfileId: principal.playerProfileId,
          gameIdRef: body.game_id as string,
          communityId: (typeof body.community_id === "string" ? body.community_id.trim() : null) || null,
          maxUses,
          expiresAt,
        });
        if ("error" in result) {
          await client.query("ROLLBACK");
          if (result.error === "unknown_game") {
            void reply.status(400).send(errorBody(ApiErrorCode.validation, "Unknown or unpublished game_id"));
            return;
          }
          if (result.error === "community_game_mismatch") {
            void reply.status(400).send(errorBody(ApiErrorCode.validation, "community_id is not linked to game_id"));
            return;
          }
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite create failed"));
          return;
        }
        await client.query("COMMIT");
        const invite = await enrichHouseholdInvite(result.row);
        void reply.status(201).send({ invite });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
  );

  app.get("/v1/invites/resolve/:code", async (request, reply) => {
    const { code } = request.params as { code: string };
    try {
      const row = await loadInviteByCode(getPool(), code);
      if (!row) {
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
  });

  app.post("/v1/invites/:id/retry", async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const row = await loadInviteById(getPool(), id);
      if (!row) {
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
  });
}