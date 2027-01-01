import { createHash, timingSafeEqual } from "node:crypto";

import type { PoolClient } from "pg";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  normalizedAgeBandForResponse,
  parseAgeSource,
  playerRequiresParentHold,
  type AgeSourceValue,
} from "../ageBand.js";
import {
  claimSecretsMatch,
  hashClaimSecret,
  parseClaimSecret,
} from "../auth/claimSecret.js";
import { mintDeviceToken, parseUuid } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";
import { isInviteUnavailable } from "../inviteEligibility.js";
import { onboardingClaimRateLimit } from "../middleware/publicRateLimit.js";
import { accountStateFromApproval } from "../setStatus.js";

type ClaimBody = {
  device_install_id?: string;
  display_name?: string;
  age_band?: string;
  age_source?: string;
  invite_code?: string;
  claim_secret?: string;
};

type ExistingInstallRow = {
  player_profile_id: string;
  household_id: string;
  display_name: string;
  is_under_13: boolean;
  claim_secret_hash: string | null;
};

function parseBearerToken(request: FastifyRequest): string | null {
  const auth = request.headers.authorization;
  const match = auth?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

function sendAlreadyClaimed(reply: FastifyReply): void {
  void reply
    .status(409)
    .send(errorBody(ApiErrorCode.alreadyClaimed, "This device install is already claimed"));
}

async function loadLatestOnboardingApproval(
  client: PoolClient,
  playerId: string,
): Promise<{ status: string | null; pendingId: string | null }> {
  const latest = await client.query<{ status: string; id: string }>(
    `SELECT id::text, status::text
     FROM parent_approval_requests
     WHERE player_profile_id = $1::uuid AND request_type = 'onboarding_claim'
     ORDER BY created_at DESC
     LIMIT 1`,
    [playerId],
  );
  const row = latest.rows[0];
  if (!row) {
    return { status: null, pendingId: null };
  }
  return {
    status: row.status,
    pendingId: row.status === "pending" ? row.id : null,
  };
}

async function bearerMatchesActiveInstallCredential(
  client: PoolClient,
  deviceUuid: string,
  bearerToken: string,
): Promise<boolean> {
  const tokenHash = createHash("sha256").update(bearerToken).digest("hex");
  const row = await client.query<{ token_hash: string }>(
    `SELECT token_hash FROM device_credentials
     WHERE device_install_id = $1::uuid AND revoked_at IS NULL
     LIMIT 1`,
    [deviceUuid],
  );
  const stored = row.rows[0]?.token_hash;
  if (!stored) {
    return false;
  }
  const a = Buffer.from(tokenHash, "hex");
  const b = Buffer.from(stored, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

async function hasReplayProof(
  client: PoolClient,
  deviceUuid: string,
  row: ExistingInstallRow,
  bearerToken: string | null,
  claimSecret: string | null,
): Promise<boolean> {
  if (bearerToken && (await bearerMatchesActiveInstallCredential(client, deviceUuid, bearerToken))) {
    return true;
  }
  if (claimSecret && claimSecretsMatch(claimSecret, row.claim_secret_hash)) {
    return true;
  }
  return false;
}

/** Revoke prior active creds for this install and insert a fresh token row for the same player. */
async function rotateDeviceCredential(
  client: PoolClient,
  householdId: string,
  playerId: string,
  deviceUuid: string,
): Promise<string> {
  const { token, tokenHash } = mintDeviceToken();
  await client.query(
    `UPDATE device_credentials
     SET revoked_at = now()
     WHERE device_install_id = $1::uuid AND revoked_at IS NULL`,
    [deviceUuid],
  );
  await client.query(
    `INSERT INTO device_credentials (
       household_id, player_profile_id, token_hash, device_install_id
     ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
    [householdId, playerId, tokenHash, deviceUuid],
  );
  await client.query(
    `INSERT INTO player_devices (player_profile_id, device_install_id, platform)
     VALUES ($1::uuid, $2::uuid, 'ios')
     ON CONFLICT (player_profile_id, device_install_id) DO UPDATE SET last_seen_at = now()`,
    [playerId, deviceUuid],
  );
  return token;
}

/** Store claim_secret hash on first Bearer-proven replay when the initial claim omitted it; never overwrite. */
async function maybeBackfillClaimSecretHash(
  client: PoolClient,
  deviceUuid: string,
  row: ExistingInstallRow,
  bearerToken: string | null,
  claimSecret: string | null,
): Promise<void> {
  if (row.claim_secret_hash || !claimSecret || !bearerToken) {
    return;
  }
  const bearerOk = await bearerMatchesActiveInstallCredential(client, deviceUuid, bearerToken);
  if (!bearerOk) {
    return;
  }
  await client.query(
    `UPDATE device_install_claims
     SET claim_secret_hash = $2
     WHERE device_install_id = $1::uuid AND claim_secret_hash IS NULL`,
    [deviceUuid, hashClaimSecret(claimSecret)],
  );
}

async function sendSuccessfulReplay(
  client: PoolClient,
  reply: FastifyReply,
  row: ExistingInstallRow,
  deviceUuid: string,
): Promise<void> {
  const { status: approvalStatus, pendingId } = await loadLatestOnboardingApproval(
    client,
    row.player_profile_id,
  );
  const token = await rotateDeviceCredential(client, row.household_id, row.player_profile_id, deviceUuid);
  await client.query("COMMIT");

  const replayAgeBand = row.is_under_13 ? "under13" : "teen";
  void reply.status(200).send({
    player_profile_id: row.player_profile_id,
    household_id: row.household_id,
    device_token: token,
    display_name: row.display_name,
    age_band: replayAgeBand,
    account_state: accountStateFromApproval(row.is_under_13, approvalStatus),
    parent_approval_request_id: pendingId,
  });
}

export async function registerOnboardingRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/onboarding/claim", { config: { rateLimit: onboardingClaimRateLimit() } }, async (request, reply) => {
    const raw = request.body;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
      return;
    }
    const body = raw as ClaimBody;

    if (body.age_band !== undefined && typeof body.age_band !== "string") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_band must be a string"));
      return;
    }
    if (body.age_source !== undefined && typeof body.age_source !== "string") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_source must be a string"));
      return;
    }
    const parsedSource = parseAgeSource(body.age_source);
    if (parsedSource === null) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_source is invalid"));
      return;
    }
    const ageSource: AgeSourceValue = parsedSource;
    if (body.display_name !== undefined && typeof body.display_name !== "string") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name must be a string"));
      return;
    }
    if (body.device_install_id !== undefined && typeof body.device_install_id !== "string") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a string"));
      return;
    }
    if (body.invite_code !== undefined && typeof body.invite_code !== "string") {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "invite_code must be a string"));
      return;
    }

    let claimSecret: string | null;
    try {
      claimSecret = parseClaimSecret(body.claim_secret);
    } catch (err) {
      if (err instanceof TypeError) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "claim_secret must be a string"));
        return;
      }
      if (err instanceof RangeError) {
        void reply
          .status(400)
          .send(
            errorBody(
              ApiErrorCode.validation,
              "claim_secret must be between 32 and 256 characters",
            ),
          );
        return;
      }
      throw err;
    }

    const displayName = body.display_name?.trim();
    if (!displayName) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name is required"));
      return;
    }

    const deviceId = body.device_install_id?.trim();
    const deviceUuid = deviceId ? parseUuid(deviceId) : null;
    if (deviceId && !deviceUuid) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a UUID"));
      return;
    }

    const isUnder13 = playerRequiresParentHold(body.age_band, ageSource);
    const accountState = isUnder13 ? "pending_parent_approval" : "approved";
    const responseAgeBand = normalizedAgeBandForResponse(body.age_band);
    const bearerToken = parseBearerToken(request);
    const inviteCode = body.invite_code?.trim();

    const pool = getPool();
    const client = await pool.connect();
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await client.query("BEGIN");

          if (deviceUuid) {
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [deviceUuid]);

            const existing = await client.query<ExistingInstallRow>(
              `SELECT dic.player_profile_id::text, dic.household_id::text,
                      pp.display_name, pp.is_under_13, dic.claim_secret_hash
               FROM device_install_claims dic
               INNER JOIN player_profiles pp ON pp.id = dic.player_profile_id
               WHERE dic.device_install_id = $1::uuid
               FOR UPDATE`,
              [deviceUuid],
            );
            const row = existing.rows[0];
            if (row) {
              const proved = await hasReplayProof(client, deviceUuid, row, bearerToken, claimSecret);
              if (!proved) {
                await client.query("ROLLBACK");
                sendAlreadyClaimed(reply);
                return;
              }
              await maybeBackfillClaimSecretHash(client, deviceUuid, row, bearerToken, claimSecret);
              await sendSuccessfulReplay(client, reply, row, deviceUuid);
              return;
            }
          }

          let householdId: string;
          if (inviteCode) {
            const inviteRow = await client.query<{
              household_id: string;
              purpose: string;
              expires_at: Date | null;
              max_uses: number | null;
              use_count: number;
            }>(
              `SELECT household_id::text, purpose, expires_at, max_uses, use_count
               FROM invites WHERE UPPER(code) = UPPER($1)
               LIMIT 1
               FOR UPDATE`,
              [inviteCode],
            );
            const invite = inviteRow.rows[0];
            if (invite) {
              if (invite.purpose === "community") {
                await client.query("ROLLBACK");
                void reply
                  .status(400)
                  .send(
                    errorBody(
                      ApiErrorCode.inviteWrongPurpose,
                      "This invite is for a private group; redeem it with POST /v1/invites/redeem",
                    ),
                  );
                return;
              }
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
            `INSERT INTO parent_settings (household_id, feed_visible_to_friends, leaderboard_opt_in)
             VALUES ($1::uuid, false, false)
             ON CONFLICT (household_id) DO NOTHING`,
            [householdId],
          );

          const profile = await client.query<{ id: string }>(
            `INSERT INTO player_profiles (household_id, display_name, is_under_13, avatar_emoji, age_source)
             VALUES ($1::uuid, $2, $3, 'figure.lacrosse', $4)
             RETURNING id::text`,
            [householdId, displayName, isUnder13, ageSource],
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

          const claimSecretHash = claimSecret ? hashClaimSecret(claimSecret) : null;

          let token: string;
          if (deviceUuid) {
            await client.query(
              `INSERT INTO device_install_claims (
                 device_install_id, player_profile_id, household_id, claim_secret_hash
               ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)`,
              [deviceUuid, playerId, householdId, claimSecretHash],
            );
            token = await rotateDeviceCredential(client, householdId, playerId, deviceUuid);
          } else {
            const minted = mintDeviceToken();
            token = minted.token;
            await client.query(
              `INSERT INTO device_credentials (
                 household_id, player_profile_id, token_hash, device_install_id
               ) VALUES ($1::uuid, $2::uuid, $3, NULL)`,
              [householdId, playerId, minted.tokenHash],
            );
          }

          if (inviteCode) {
            const bumped = await client.query(
              `UPDATE invites SET use_count = use_count + 1
               WHERE UPPER(code) = UPPER($1)
                 AND NOT (expires_at IS NOT NULL AND expires_at <= now())
                 AND (max_uses IS NULL OR (max_uses > 0 AND use_count < max_uses))
               RETURNING id`,
              [inviteCode],
            );
            if ((bumped.rowCount ?? 0) === 0) {
              await client.query("ROLLBACK");
              void reply.status(410).send(errorBody(ApiErrorCode.inviteExpired, "Invite is no longer available"));
              return;
            }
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
          return;
        } catch (err) {
          await client.query("ROLLBACK");
          if (
            deviceUuid &&
            attempt === 0 &&
            err &&
            typeof err === "object" &&
            "code" in err &&
            err.code === "23505"
          ) {
            continue;
          }
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Onboarding claim unavailable"));
          return;
        }
      }
    } finally {
      client.release();
    }
  });
}
