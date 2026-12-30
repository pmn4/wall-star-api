import { createHash, randomBytes } from "node:crypto";

import type { FastifyRequest } from "fastify";

import { getPool } from "../db.js";
import { ApiError, ApiErrorCode } from "../errors.js";

export type DevicePrincipal = {
  credentialId: string;
  householdId: string;
  playerProfileId: string;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseUuid(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  return UUID_RE.test(value) ? value : null;
}

/** Mint a bearer token and its stored SHA-256 hex digest. */
export function mintDeviceToken(): { token: string; tokenHash: string } {
  const token = `wst_${randomBytes(32).toString("base64url")}`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { token, tokenHash };
}

export async function requireDevicePrincipal(request: FastifyRequest): Promise<DevicePrincipal> {
  const auth = request.headers.authorization;
  const match = auth?.match(/^Bearer\s+(\S+)$/i);
  if (!match?.[1]) {
    throw new ApiError(ApiErrorCode.unauthorized, "Device token required", 401);
  }
  const tokenHash = createHash("sha256").update(match[1]).digest("hex");
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    household_id: string;
    player_profile_id: string;
    revoked_at: Date | null;
  }>(
    `SELECT id::text, household_id::text, player_profile_id::text, revoked_at
     FROM device_credentials
     WHERE token_hash = $1
     LIMIT 1`,
    [tokenHash],
  );
  const row = result.rows[0];
  if (!row || row.revoked_at) {
    throw new ApiError(ApiErrorCode.unauthorized, "Invalid or revoked device token", 401);
  }
  return {
    credentialId: row.id,
    householdId: row.household_id,
    playerProfileId: row.player_profile_id,
  };
}

/**
 * When Authorization is absent, returns null (anonymous read).
 * When present, requires a valid device token (invalid → unauthorized).
 */
export async function resolveOptionalDevicePrincipal(
  request: FastifyRequest,
): Promise<DevicePrincipal | null> {
  const auth = request.headers.authorization;
  if (!auth?.trim()) {
    return null;
  }
  return requireDevicePrincipal(request);
}
