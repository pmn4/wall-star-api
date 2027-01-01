import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  normalizedAgeBandForResponse,
  parseAgeSource,
  playerRequiresParentHold,
  type AgeSourceValue,
} from "../ageBand.js";
import { LINK_CODE_TTL_MS, mintHouseholdLinkCode } from "../auth/linkCode.js";
import { requireDevicePrincipal, parseUuid } from "../auth/deviceToken.js";
import { requireHouseholdPrincipal } from "../auth/householdPrincipal.js";
import { isParentSelfLinkExchangeEnabled } from "../config/allowUnverifiedU13Consent.js";
import {
  insertPlayerDeviceCredential,
  rotatePlayerDeviceCredential,
} from "../households/deviceCredential.js";
import {
  deviceInstallBelongsToHousehold,
  loadCredentialBoundInstall,
} from "../households/installAccess.js";
import { loadPickerAliasesForPlayers } from "../households/playerAlias.js";
import { householdPlayerLimitMax } from "../households/playerLimit.js";
import { parentLinkCodeDeviceRateLimitPreHandler } from "../middleware/parentLinkCodeRateLimit.js";
import {
  onboardingClaimRateLimit,
  parentLinkCodeRateLimitByIp,
} from "../middleware/publicRateLimit.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

type CreatePlayerBody = {
  display_name?: string;
  age_band?: string;
  age_source?: string;
  device_install_id?: string;
};

type MintTokenBody = {
  device_install_id?: string;
};

type PlayerPickerStatus = "active" | "pending_parent_approval";

function readDeviceInstallId(request: FastifyRequest, bodyInstall?: string): string | null {
  const header = request.headers["x-device-install-id"];
  const fromHeader = typeof header === "string" ? header.trim() : "";
  const fromBody = bodyInstall?.trim() ?? "";
  const raw = fromBody || fromHeader;
  if (!raw) {
    return null;
  }
  return parseUuid(raw);
}

function pickerStatus(isUnder13: boolean, onboardingApprovalStatus: string | null): PlayerPickerStatus {
  if (!isUnder13) {
    return "active";
  }
  if (onboardingApprovalStatus === "approved") {
    return "active";
  }
  return "pending_parent_approval";
}

async function ensureAddPlayerDeviceInstallAllowed(
  principal: Awaited<ReturnType<typeof requireHouseholdPrincipal>>,
  deviceUuid: string,
): Promise<void> {
  const pool = getPool();
  if (principal.kind === "device") {
    const boundInstall = await loadCredentialBoundInstall(pool, principal.credentialId);
    if (!boundInstall || boundInstall !== deviceUuid) {
      throw new ApiError(ApiErrorCode.forbidden, "Device install mismatch", 403);
    }
    return;
  }
  const owned = await deviceInstallBelongsToHousehold(pool, deviceUuid, principal.householdId);
  if (!owned) {
    throw new ApiError(ApiErrorCode.forbidden, "Device install not in household", 403);
  }
}

async function parseCreatePlayerBody(
  request: FastifyRequest,
  reply: import("fastify").FastifyReply,
): Promise<{
  displayName: string;
  ageBandResponse: string;
  ageSource: AgeSourceValue;
  isUnder13: boolean;
  deviceUuid: string;
} | null> {
  const raw = request.body;
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
    return null;
  }
  const body = raw as CreatePlayerBody;

  if (body.age_band !== undefined && typeof body.age_band !== "string") {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_band must be a string"));
    return null;
  }
  if (body.age_source !== undefined && typeof body.age_source !== "string") {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_source must be a string"));
    return null;
  }
  const parsedSource = parseAgeSource(body.age_source);
  if (parsedSource === null) {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "age_source is invalid"));
    return null;
  }
  if (body.display_name !== undefined && typeof body.display_name !== "string") {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name must be a string"));
    return null;
  }
  if (body.device_install_id !== undefined && typeof body.device_install_id !== "string") {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a string"));
    return null;
  }

  const displayName = body.display_name?.trim();
  if (!displayName) {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "display_name is required"));
    return null;
  }

  const deviceId = body.device_install_id?.trim();
  const deviceUuid = deviceId ? parseUuid(deviceId) : null;
  if (!deviceUuid) {
    void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a UUID"));
    return null;
  }

  const isUnder13 = playerRequiresParentHold(body.age_band, parsedSource);
  return {
    displayName,
    ageBandResponse: normalizedAgeBandForResponse(body.age_band),
    ageSource: parsedSource,
    isUnder13,
    deviceUuid,
  };
}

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

  app.get("/v1/households/me/players", async (request, reply) => {
    let principal;
    try {
      principal = await requireHouseholdPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const pool = getPool();
    const rows = await pool.query<{
      id: string;
      avatar_emoji: string;
      is_under_13: boolean;
      approval_status: string | null;
    }>(
      `SELECT p.id::text, p.avatar_emoji, p.is_under_13,
              (
                SELECT par.status::text
                FROM parent_approval_requests par
                WHERE par.player_profile_id = p.id
                  AND par.request_type = 'onboarding_claim'
                ORDER BY par.created_at DESC
                LIMIT 1
              ) AS approval_status
       FROM player_profiles p
       WHERE p.household_id = $1::uuid
       ORDER BY p.created_at ASC`,
      [principal.householdId],
    );

    const playerIds = rows.rows.map((r) => r.id);
    const aliases = await loadPickerAliasesForPlayers(pool, playerIds);
    const players = rows.rows.map((row) => ({
      player_profile_id: row.id,
      alias: aliases.get(row.id) ?? "",
      avatar_emoji: row.avatar_emoji,
      status: pickerStatus(row.is_under_13, row.approval_status),
    }));

    void reply.status(200).send({ players });
  });

  app.post(
    "/v1/households/me/players",
    { config: { rateLimit: onboardingClaimRateLimit() } },
    async (request, reply) => {
    let principal;
    try {
      principal = await requireHouseholdPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const parsed = await parseCreatePlayerBody(request, reply);
    if (!parsed) {
      return;
    }
    const { displayName, ageBandResponse, ageSource, isUnder13, deviceUuid } = parsed;

    try {
      await ensureAddPlayerDeviceInstallAllowed(principal, deviceUuid);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const householdId = principal.householdId;
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [householdId]);

      const countRow = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM player_profiles WHERE household_id = $1::uuid`,
        [householdId],
      );
      const count = Number(countRow.rows[0]?.count ?? "0");
      if (count >= householdPlayerLimitMax()) {
        await client.query("ROLLBACK");
        void reply
          .status(409)
          .send(errorBody(ApiErrorCode.householdPlayerLimit, "Household player limit reached"));
        return;
      }

      const needsSiblingApproval = isUnder13 && principal.kind === "device";
      const responseStatus: PlayerPickerStatus =
        needsSiblingApproval ? "pending_parent_approval" : "active";

      const profile = await client.query<{ id: string }>(
        `INSERT INTO player_profiles (household_id, display_name, is_under_13, avatar_emoji, age_source)
         VALUES ($1::uuid, $2, $3, 'figure.lacrosse', $4)
         RETURNING id::text`,
        [householdId, displayName, isUnder13, ageSource],
      );
      const playerId = profile.rows[0]?.id;
      if (!playerId) {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Could not create player"));
        return;
      }

      let approvalRequestId: string | undefined;
      if (needsSiblingApproval) {
        const approval = await client.query<{ id: string }>(
          `INSERT INTO parent_approval_requests (
             household_id, player_profile_id, request_type, payload, status
           ) VALUES ($1::uuid, $2::uuid, 'onboarding_claim', $3::jsonb, 'pending')
           RETURNING id::text`,
          [
            householdId,
            playerId,
            JSON.stringify({ display_name: displayName, age_band: ageBandResponse }),
          ],
        );
        approvalRequestId = approval.rows[0]?.id;
      } else if (isUnder13 && principal.kind === "parent") {
        // Parent creation satisfies onboarding gate; sets follow canPublishForPlayer like post-approve claim.
        await client.query(
          `INSERT INTO parent_approval_requests (
             household_id, player_profile_id, request_type, payload, status, resolved_at
           ) VALUES ($1::uuid, $2::uuid, 'onboarding_claim', $3::jsonb, 'approved', now())`,
          [
            householdId,
            playerId,
            JSON.stringify({
              display_name: displayName,
              age_band: ageBandResponse,
              decided_by_parent_account_id: principal.parentAccountId,
            }),
          ],
        );
      }

      const deviceToken = await insertPlayerDeviceCredential(
        client,
        householdId,
        playerId,
        deviceUuid,
      );

      await client.query("COMMIT");
      void reply.status(201).send({
        player_profile_id: playerId,
        device_token: deviceToken,
        household_id: householdId,
        age_band: ageBandResponse,
        status: responseStatus,
        ...(approvalRequestId ? { approval_request_id: approvalRequestId } : {}),
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Could not create player"));
    } finally {
      client.release();
    }
  },
  );

  app.post(
    "/v1/households/me/players/:playerProfileId/token",
    { config: { rateLimit: onboardingClaimRateLimit() } },
    async (request, reply) => {
      let principal;
      try {
        principal = await requireHouseholdPrincipal(request, reply);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }

      const playerProfileId = parseUuid((request.params as { playerProfileId: string }).playerProfileId);
      if (!playerProfileId) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "playerProfileId must be a UUID"));
        return;
      }

      const raw = request.body;
      if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const bodyInstall =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as MintTokenBody).device_install_id
          : undefined;
      if (bodyInstall !== undefined && typeof bodyInstall !== "string") {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "device_install_id must be a string"));
        return;
      }

      const deviceUuid = readDeviceInstallId(request, bodyInstall);
      if (!deviceUuid) {
        void reply
          .status(400)
          .send(errorBody(ApiErrorCode.validation, "device_install_id must be a UUID"));
        return;
      }

      const pool = getPool();

      if (principal.kind === "device") {
        const cred = await pool.query<{ device_install_id: string | null }>(
          `SELECT device_install_id::text FROM device_credentials WHERE id = $1::uuid LIMIT 1`,
          [principal.credentialId],
        );
        const boundInstall = cred.rows[0]?.device_install_id;
        if (!boundInstall || boundInstall !== deviceUuid) {
          void reply.status(403).send(errorBody(ApiErrorCode.forbidden, "Device install mismatch"));
          return;
        }
      }

      const player = await pool.query<{ household_id: string }>(
        `SELECT household_id::text FROM player_profiles WHERE id = $1::uuid LIMIT 1`,
        [playerProfileId],
      );
      const row = player.rows[0];
      if (!row || row.household_id !== principal.householdId) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Player not found"));
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const deviceToken = await rotatePlayerDeviceCredential(
          client,
          principal.householdId,
          playerProfileId,
          deviceUuid,
        );
        await client.query("COMMIT");
        void reply.status(201).send({ device_token: deviceToken });
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Could not mint device token"));
      } finally {
        client.release();
      }
    },
  );
}
