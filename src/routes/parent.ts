import type { FastifyInstance } from "fastify";

import {
  parseApprovalRequestId,
  requireParentPrincipal,
} from "../../internal/privacy/parentRouteGuard.js";
import { clearLobbyStatsCache } from "../bootstrap/gameLobbyStats.js";
import { awardBadgesForPostedSet } from "../badges/awardBadges.js";
import { ensureFeedEventForPostedSet } from "../feed/writeFeedEvent.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

/** Stub parent approve only in dev/test; unset NODE_ENV is disabled (fail closed). */
function isStubParentApproveEnabled(): boolean {
  const env = process.env.NODE_ENV?.trim().toLowerCase();
  return env === "development" || env === "test";
}

export async function registerParentRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/parent/approvals/:requestId/approve", async (request, reply) => {
    if (!isStubParentApproveEnabled()) {
      void reply
        .status(501)
        .send(errorBody(ApiErrorCode.notImplemented, "Parent approval not available in production"));
      return;
    }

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
      const pending = await client.query<{
        id: string;
        household_id: string;
        player_profile_id: string;
        status: string;
      }>(
        `SELECT id::text, household_id::text, player_profile_id::text, status::text
         FROM parent_approval_requests
         WHERE id = $1::uuid
         FOR UPDATE`,
        [approvalId],
      );
      const row = pending.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Approval request not found"));
        return;
      }
      if (row.household_id !== principal.householdId) {
        await client.query("ROLLBACK");
        void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Approval request not in your household"));
        return;
      }
      if (row.status !== "pending") {
        await client.query("ROLLBACK");
        void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Approval request is not pending"));
        return;
      }

      await client.query(
        `UPDATE parent_approval_requests
         SET status = 'approved', resolved_at = now()
         WHERE id = $1::uuid`,
        [approvalId],
      );

      const publishedSets = await client.query<{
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
      );

      for (const published of publishedSets.rows) {
        await ensureFeedEventForPostedSet(client, row.player_profile_id, published.id, {
          game_id: published.game_id,
          rep_count: published.rep_count,
          client_set_id: published.client_set_id,
        });
      }

      await client.query("COMMIT");
      clearLobbyStatsCache();

      for (const published of publishedSets.rows) {
        await awardBadgesForPostedSet(client, row.player_profile_id, published.id, request.log);
      }
      void reply.send({
        id: row.id,
        status: "approved",
        player_profile_id: row.player_profile_id,
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Approve unavailable"));
    } finally {
      client.release();
    }
  });
}