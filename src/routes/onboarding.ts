import type { FastifyInstance } from "fastify";

import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";

const WOLVES_HOUSEHOLD_ID = "b2222222-2222-4222-8222-222222222222";

type ClaimBody = {
  device_install_id?: string;
  display_name?: string;
  age_band?: string;
  invite_code?: string;
};

export async function registerOnboardingRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/onboarding/claim", async (request, reply) => {
    const body = request.body as ClaimBody;
    const displayName = body.display_name?.trim();
    if (!displayName) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name is required"));
      return;
    }

    const isUnder13 = body.age_band === "under13" || body.age_band == null;
    const accountState = isUnder13 ? "pending_parent_approval" : "approved";

    try {
      const pool = getPool();
      const profile = await pool.query<{ id: string }>(
        `INSERT INTO player_profiles (household_id, display_name, is_under_13, avatar_emoji)
         VALUES ($1, $2, $3, 'figure.lacrosse')
         RETURNING id::text`,
        [WOLVES_HOUSEHOLD_ID, displayName, isUnder13],
      );
      const playerId = profile.rows[0]?.id;
      if (!playerId) {
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Claim failed"));
        return;
      }

      const deviceId = body.device_install_id?.trim();
      const deviceUuidRe =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (deviceId && deviceUuidRe.test(deviceId)) {
        await pool.query(
          `INSERT INTO player_devices (player_profile_id, device_install_id, platform)
           VALUES ($1, $2::uuid, 'ios')
           ON CONFLICT (player_profile_id, device_install_id) DO UPDATE SET last_seen_at = now()`,
          [playerId, deviceId],
        );
      }

      if (body.invite_code) {
        await pool.query(
          `UPDATE invites SET use_count = use_count + 1 WHERE UPPER(code) = UPPER($1)`,
          [body.invite_code],
        );
      }

      void reply.status(201).send({
        player_profile_id: playerId,
        display_name: displayName,
        age_band: body.age_band ?? "under13",
        account_state: accountState,
      });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Onboarding claim unavailable"));
    }
  });
}