import type { FastifyInstance } from "fastify";

import { isUnder13AgeBand, normalizedAgeBandForResponse } from "../ageBand.js";
import { mintDeviceToken, parseUuid } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";
import { isInviteUnavailable } from "../inviteEligibility.js";

type ClaimBody = {
  device_install_id?: string;
  display_name?: string;
  age_band?: string;
  invite_code?: string;
};

export async function registerOnboardingRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/onboarding/claim", async (request, reply) => {
    const raw = request.body;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
      return;
    }
    const body = raw as ClaimBody;
    const displayName = body.display_name?.trim();
    if (!displayName) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name is required"));
      return;
    }

    const isUnder13 = isUnder13AgeBand(body.age_band);
    const accountState = isUnder13 ? "pending_parent_approval" : "approved";
    const responseAgeBand = normalizedAgeBandForResponse(body.age_band);

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      let householdId: string;
      const inviteCode = body.invite_code?.trim();
      if (inviteCode) {
        const inviteRow = await client.query<{
          household_id: string;
          expires_at: Date | null;
          max_uses: number | null;
          use_count: number;
        }>(
          `SELECT household_id::text, expires_at, max_uses, use_count
           FROM invites WHERE UPPER(code) = UPPER($1) LIMIT 1`,
          [inviteCode],
        );
        const invite = inviteRow.rows[0];
        if (invite) {
          if (isInviteUnavailable(invite)) {
            await client.query("ROLLBACK");
            void reply.status(410).send(errorBody(ApiErrorCode.inviteExpired, "Invite is no longer available"));
            return;
          }
          householdId = invite.household_id;
        } else {
          const created = await client.query<{ id: string }>(
            `INSERT INTO households DEFAULT VALUES RETURNING id::text`,
          );
          householdId = created.rows[0]?.id ?? "";
        }
      } else {
        const created = await client.query<{ id: string }>(
          `INSERT INTO households DEFAULT VALUES RETURNING id::text`,
        );
        householdId = created.rows[0]?.id ?? "";
      }
      if (!householdId) {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Claim failed"));
        return;
      }

      await client.query(
        `INSERT INTO parent_settings (household_id) VALUES ($1::uuid)
         ON CONFLICT (household_id) DO NOTHING`,
        [householdId],
      );

      const profile = await client.query<{ id: string }>(
        `INSERT INTO player_profiles (household_id, display_name, is_under_13, avatar_emoji)
         VALUES ($1::uuid, $2, $3, 'figure.lacrosse')
         RETURNING id::text`,
        [householdId, displayName, isUnder13],
      );
      const playerId = profile.rows[0]?.id;
      if (!playerId) {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Claim failed"));
        return;
      }

      let approvalRequestId: string | null = null;
      if (isUnder13) {
        const approval = await client.query<{ id: string }>(
          `INSERT INTO parent_approval_requests (
             household_id, player_profile_id, request_type, payload, status
           ) VALUES ($1::uuid, $2::uuid, 'onboarding_claim', $3::jsonb, 'pending')
           RETURNING id::text`,
          [
            householdId,
            playerId,
            JSON.stringify({ display_name: displayName, age_band: responseAgeBand }),
          ],
        );
        approvalRequestId = approval.rows[0]?.id ?? null;
      }

      const deviceId = body.device_install_id?.trim();
      const deviceUuid = deviceId ? parseUuid(deviceId) : null;
      if (deviceId && !deviceUuid) {
        await client.query("ROLLBACK");
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a UUID"));
        return;
      }

      const { token, tokenHash } = mintDeviceToken();
      await client.query(
        `INSERT INTO device_credentials (
           household_id, player_profile_id, token_hash, device_install_id
         ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
        [householdId, playerId, tokenHash, deviceUuid],
      );

      if (deviceUuid) {
        await client.query(
          `INSERT INTO player_devices (player_profile_id, device_install_id, platform)
           VALUES ($1::uuid, $2::uuid, 'ios')
           ON CONFLICT (player_profile_id, device_install_id) DO UPDATE SET last_seen_at = now()`,
          [playerId, deviceUuid],
        );
      }

      if (inviteCode) {
        await client.query(
          `UPDATE invites SET use_count = use_count + 1 WHERE UPPER(code) = UPPER($1)`,
          [inviteCode],
        );
      }

      await client.query("COMMIT");

      void reply.status(201).send({
        player_profile_id: playerId,
        household_id: householdId,
        device_token: token,
        display_name: displayName,
        age_band: responseAgeBand,
        account_state: accountState,
        parent_approval_request_id: approvalRequestId,
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Onboarding claim unavailable"));
    } finally {
      client.release();
    }
  });
}