import type { FastifyInstance } from "fastify";

import { LINK_CODE_TTL_MS, mintHouseholdLinkCode } from "../auth/linkCode.js";
import { requireDevicePrincipal } from "../auth/deviceToken.js";
import { isParentSelfLinkExchangeEnabled } from "../config/allowUnverifiedU13Consent.js";
import { parentLinkCodeDeviceRateLimitPreHandler } from "../middleware/parentLinkCodeRateLimit.js";
import { parentLinkCodeRateLimitByIp } from "../middleware/publicRateLimit.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

export async function registerHouseholdRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/v1/households/me/parent-link-code",
    {
      config: { rateLimit: parentLinkCodeRateLimitByIp() },
      preHandler: parentLinkCodeDeviceRateLimitPreHandler,
    },
    async (request, reply) => {
      if (!isParentSelfLinkExchangeEnabled()) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Not found"));
        return;
      }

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

      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [principal.householdId]);

        await client.query(
          `UPDATE household_link_codes
           SET revoked_at = now()
           WHERE household_id = $1::uuid
             AND used_at IS NULL
             AND revoked_at IS NULL
             AND expires_at > now()`,
          [principal.householdId],
        );

        const { code, codeHash } = mintHouseholdLinkCode();
        const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);

        await client.query(
          `INSERT INTO household_link_codes (
             household_id, code_hash, created_by_player_profile_id, expires_at
           ) VALUES ($1::uuid, $2, $3::uuid, $4::timestamptz)`,
          [principal.householdId, codeHash, principal.playerProfileId, expiresAt],
        );

        await client.query("COMMIT");
        void reply.status(201).send({
          code,
          expires_at: expiresAt.toISOString(),
        });
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Link code unavailable"));
      } finally {
        client.release();
      }
    },
  );
}