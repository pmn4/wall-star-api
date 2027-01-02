import { createHash } from "node:crypto";

import type { FastifyInstance } from "fastify";

import { hashLinkCode } from "../auth/linkCode.js";
import { mintParentToken } from "../auth/parentToken.js";
import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import {
  parseApprovalRequestId,
  requireParentPrincipal,
} from "../../internal/privacy/parentRouteGuard.js";
import { ConsentMethod } from "../../internal/privacy/parentConsent.js";
import { isParentSelfLinkExchangeEnabled } from "../config/allowUnverifiedU13Consent.js";
import { parentSessionRateLimitByIp } from "../middleware/publicRateLimit.js";
import { lockActiveCommunityForShare } from "../communities/communityAccess.js";
import {
  executeGroupCreateApproval,
  executeGroupJoinApproval,
  REQUEST_TYPE_GROUP_CREATE,
  REQUEST_TYPE_GROUP_JOIN,
  type GroupJoinPayload,
} from "../communities/parentGroupApproval.js";
import { clearLobbyStatsCache } from "../bootstrap/gameLobbyStats.js";
import { awardBadgesForPostedSet } from "../badges/awardBadges.js";
import { ensureFeedEventForPostedSet } from "../feed/writeFeedEvent.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { registerParentConsentRoutes } from "../parent/consentRoutes.js";
import { registerParentSettingsRoutes } from "../parent/parentSettingsRoutes.js";
import { registerPrivateGroupNameRoutes } from "../parent/privateGroupNameRoutes.js";
import { getConsentMessageSender } from "../parent/consentSender.js";
import {
  listParentApprovalsForHousehold,
  type ParentApprovalListStatus,
} from "../parent/listParentApprovals.js";

function sendInvalidLinkCode(reply: import("fastify").FastifyReply): void {
  void reply.status(401).send(errorBody(ApiErrorCode.unauthorized, "Invalid or expired link code"));
}

export async function registerParentRoutes(app: FastifyInstance): Promise<void> {
  registerParentConsentRoutes(app, getConsentMessageSender);
  await registerParentSettingsRoutes(app);
  await registerPrivateGroupNameRoutes(app);

  app.post(
    "/v1/parent/session",
    { config: { rateLimit: parentSessionRateLimitByIp() } },
    async (request, reply) => {
      if (!isParentSelfLinkExchangeEnabled()) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Not found"));
        return;
      }

      const raw = request.body;
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const code = (raw as { code?: unknown }).code;
      if (typeof code !== "string" || !code.trim()) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "code is required"));
        return;
      }

      const codeHash = hashLinkCode(code);
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        const claimed = await client.query<{
          id: string;
          household_id: string;
        }>(
          `UPDATE household_link_codes
           SET used_at = now()
           WHERE code_hash = $1
             AND used_at IS NULL
             AND revoked_at IS NULL
             AND expires_at > now()
           RETURNING id::text, household_id::text`,
          [codeHash],
        );
        const linkRow = claimed.rows[0];
        if (!linkRow) {
          await client.query("ROLLBACK");
          sendInvalidLinkCode(reply);
          return;
        }

        const parentRow = await client.query<{ id: string }>(
          `INSERT INTO parent_accounts (household_id, consent_method, consent_verified_at)
           VALUES ($1::uuid, $2, NULL)
           RETURNING id::text`,
          [linkRow.household_id, ConsentMethod.unverified],
        );
        const parentAccountId = parentRow.rows[0]?.id;
        if (!parentAccountId) {
          await client.query("ROLLBACK");
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Session unavailable"));
          return;
        }

        const { token, tokenHash } = mintParentToken();
        await client.query(
          `INSERT INTO parent_credentials (parent_account_id, token_hash)
           VALUES ($1::uuid, $2)`,
          [parentAccountId, tokenHash],
        );

        await client.query("COMMIT");
        void reply.status(201).send({
          parent_token: token,
          parent_account_id: parentAccountId,
          household_id: linkRow.household_id,
          consent_method: ConsentMethod.unverified,
        });
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Session unavailable"));
      } finally {
        client.release();
      }
    },
  );

  app.post("/v1/parent/credentials/revoke", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const auth = request.headers.authorization;
    const bearer = auth?.match(/^Bearer\s+(\S+)$/i);
    const wspToken = bearer?.[1];
    if (!wspToken?.toLowerCase().startsWith("wsp_")) {
      void reply
        .status(400)
        .send(errorBody(ApiErrorCode.validation, "Revoke requires a wsp_ parent token"));
      return;
    }

    const raw = request.body;
    let revokeAll = false;
    if (raw != null) {
      if (typeof raw !== "object" || Array.isArray(raw)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const all = (raw as { all?: unknown }).all;
      if (all !== undefined && typeof all !== "boolean") {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "all must be a boolean when present"));
        return;
      }
      revokeAll = all === true;
    }

    const pool = getPool();
    const tokenHash = createHash("sha256").update(wspToken).digest("hex");

    if (revokeAll) {
      await pool.query(
        `UPDATE parent_credentials
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE parent_account_id = $1::uuid
           AND revoked_at IS NULL`,
        [principal.parentAccountId],
      );
    } else {
      await pool.query(
        `UPDATE parent_credentials
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE token_hash = $1
           AND parent_account_id = $2::uuid
           AND revoked_at IS NULL`,
        [tokenHash, principal.parentAccountId],
      );
    }

    void reply.status(204).send();
  });

  app.get("/v1/parent/approvals", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const rawStatus = (request.query as { status?: unknown }).status;
    let status: ParentApprovalListStatus = "pending";
    if (rawStatus !== undefined) {
      if (typeof rawStatus !== "string") {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "status must be a string"));
        return;
      }
      const normalized = rawStatus.trim().toLowerCase();
      if (normalized === "pending" || normalized === "approved" || normalized === "denied") {
        status = normalized;
      } else {
        void reply
          .status(400)
          .send(errorBody(ApiErrorCode.validation, "status must be pending, approved, or denied"));
        return;
      }
    }

    const pool = getPool();
    const approvals = await listParentApprovalsForHousehold(pool, principal.householdId, status);
    void reply.send({ approvals });
  });

  app.post("/v1/parent/approvals/:requestId/approve", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const { requestId } = request.params as { requestId: string };
    const approvalId = parseApprovalRequestId(requestId);
    if (!approvalId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "requestId must be a UUID"));
      return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const preview = await client.query<{
        household_id: string;
        request_type: string;
        payload: Record<string, unknown>;
      }>(
        `SELECT household_id::text, request_type, payload
         FROM parent_approval_requests
         WHERE id = $1::uuid`,
        [approvalId],
      );
      const previewRow = preview.rows[0];
      if (!previewRow || previewRow.household_id !== principal.householdId) {
        await client.query("ROLLBACK");
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Approval request not found"));
        return;
      }
      if (previewRow.request_type === REQUEST_TYPE_GROUP_JOIN) {
        const joinPayload = previewRow.payload as GroupJoinPayload;
        const communityId = joinPayload?.community_id;
        if (typeof communityId === "string" && communityId) {
          if (!(await lockActiveCommunityForShare(client, communityId))) {
            await client.query("ROLLBACK");
            void reply
              .status(410)
              .send(errorBody(ApiErrorCode.inviteExpired, "This invite link has expired."));
            return;
          }
        }
      }

      const pending = await client.query<{
        id: string;
        household_id: string;
        player_profile_id: string;
        status: string;
        request_type: string;
        payload: Record<string, unknown>;
      }>(
        `SELECT id::text, household_id::text, player_profile_id::text, status::text,
                request_type, payload
         FROM parent_approval_requests
         WHERE id = $1::uuid
         FOR UPDATE`,
        [approvalId],
      );
      const row = pending.rows[0];
      if (!row || row.household_id !== principal.householdId) {
        await client.query("ROLLBACK");
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Approval request not found"));
        return;
      }
      if (row.status !== "pending") {
        await client.query("ROLLBACK");
        void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Approval request is not pending"));
        return;
      }

      if (row.request_type === REQUEST_TYPE_GROUP_CREATE) {
        const created = await executeGroupCreateApproval(client, {
          ...row,
          payload: row.payload as Parameters<typeof executeGroupCreateApproval>[1]["payload"],
        });
        if ("error" in created) {
          await client.query("ROLLBACK");
          if (created.error === "consent") {
            void reply
              .status(403)
              .send(
                errorBody(
                  ApiErrorCode.parentConsentRequired,
                  "Verifiable parental consent is required before approving this group",
                ),
              );
            return;
          }
          void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Could not create group from approval"));
          return;
        }
        await client.query(
          `UPDATE parent_approval_requests
           SET status = 'approved', resolved_at = now()
           WHERE id = $1::uuid`,
          [approvalId],
        );
        await client.query("COMMIT");
        void reply.send({
          id: row.id,
          status: "approved",
          community_id: created.communityId,
        });
        return;
      }

      if (row.request_type === REQUEST_TYPE_GROUP_JOIN) {
        const joined = await executeGroupJoinApproval(client, {
          ...row,
          payload: row.payload as Parameters<typeof executeGroupJoinApproval>[1]["payload"],
        });
        if ("error" in joined) {
          await client.query("ROLLBACK");
          if (joined.error === "consent") {
            void reply
              .status(403)
              .send(
                errorBody(
                  ApiErrorCode.parentConsentRequired,
                  "Verifiable parental consent is required before approving this join",
                ),
              );
            return;
          }
          if (joined.error === "invite_expired") {
            void reply
              .status(410)
              .send(errorBody(ApiErrorCode.inviteExpired, "This invite link has expired."));
            return;
          }
          void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Could not complete join from approval"));
          return;
        }
        await client.query(
          `UPDATE parent_approval_requests
           SET status = 'approved', resolved_at = now()
           WHERE id = $1::uuid`,
          [approvalId],
        );
        await client.query("COMMIT");
        void reply.send({
          id: row.id,
          status: "approved",
          community_id: joined.communityId,
        });
        return;
      }

      // Gate onboarding approve like groups: no status flip or publish until VPC passes the household.
      if (!(await canPublishForPlayer(client, row.player_profile_id))) {
        await client.query("ROLLBACK");
        void reply
          .status(403)
          .send(
            errorBody(
              ApiErrorCode.parentConsentRequired,
              "Verifiable parental consent is required before approving this claim",
            ),
          );
        return;
      }

      await client.query(
        `UPDATE parent_approval_requests
         SET status = 'approved', resolved_at = now()
         WHERE id = $1::uuid`,
        [approvalId],
      );

      const publishedSets = (
        await client.query<{
          id: string;
          client_set_id: string;
          rep_count: number;
          game_id: string;
        }>(
          `UPDATE set_records sr
           SET published_to_leaderboard = true
           FROM game_sessions gs
           WHERE gs.id = sr.game_session_id
             AND gs.player_profile_id = $1::uuid
             AND sr.published_to_leaderboard = false
           RETURNING sr.id::text AS id,
                     sr.client_set_id::text,
                     sr.rep_count,
                     gs.game_id::text`,
          [row.player_profile_id],
        )
      ).rows;

      for (const published of publishedSets) {
        await ensureFeedEventForPostedSet(client, row.player_profile_id, published.id, {
          game_id: published.game_id,
          rep_count: published.rep_count,
          client_set_id: published.client_set_id,
        });
      }

      await client.query("COMMIT");
      clearLobbyStatsCache();

      for (const published of publishedSets) {
        await awardBadgesForPostedSet(client, row.player_profile_id, published.id, request.log);
      }
      void reply.send({
        id: row.id,
        status: "approved",
        player_profile_id: row.player_profile_id,
        sets_published: true,
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Approve unavailable"));
    } finally {
      client.release();
    }
  });

  app.post("/v1/parent/approvals/:requestId/deny", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const { requestId } = request.params as { requestId: string };
    const approvalId = parseApprovalRequestId(requestId);
    if (!approvalId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "requestId must be a UUID"));
      return;
    }

    const pool = getPool();
    const updated = await pool.query<{ id: string; request_type: string }>(
      `UPDATE parent_approval_requests
       SET status = 'denied', resolved_at = now()
       WHERE id = $1::uuid
         AND household_id = $2::uuid
         AND status = 'pending'
       RETURNING id::text, request_type`,
      [approvalId, principal.householdId],
    );
    const row = updated.rows[0];
    if (!row) {
      const existing = await pool.query<{ household_id: string; status: string }>(
        `SELECT household_id::text, status::text FROM parent_approval_requests WHERE id = $1::uuid`,
        [approvalId],
      );
      const ex = existing.rows[0];
      if (!ex || ex.household_id !== principal.householdId) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Approval request not found"));
        return;
      }
      void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Approval request is not pending"));
      return;
    }
    void reply.send({ id: row.id, status: "denied", request_type: row.request_type });
  });
}
