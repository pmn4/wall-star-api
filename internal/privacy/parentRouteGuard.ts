import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { parseUuid } from "../../src/auth/deviceToken.js";
import { getPool } from "../../src/db.js";
import { ApiError, ApiErrorCode } from "../../src/errors.js";

function isStubParentBearerEnabled(): boolean {
  const env = process.env.NODE_ENV?.trim().toLowerCase();
  return env === "development" || env === "test";
}

/**
 * Require `Authorization: Bearer wsp_…` (hashed parent_credentials) or, in dev/test only,
 * `Bearer parent:<parent_accounts.id>`.
 */
export async function requireParentPrincipal(
  request: FastifyRequest,
  _reply: FastifyReply,
  options?: { allowRevokedCredential?: boolean },
): Promise<{ parentAccountId: string; householdId: string }> {
  const auth = request.headers.authorization;
  const bearer = auth?.match(/^Bearer\s+(\S+)$/i);
  if (!bearer?.[1]) {
    throw new ApiError(ApiErrorCode.unauthorized, "Parent token required", 401);
  }
  const token = bearer[1];

  if (token.toLowerCase().startsWith("wst_")) {
    throw new ApiError(ApiErrorCode.forbidden, "Device token cannot access parent routes", 403);
  }

  if (token.toLowerCase().startsWith("wsp_")) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const pool = getPool();
    const result = await pool.query<{
      parent_account_id: string;
      household_id: string;
      revoked_at: Date | null;
    }>(
      `SELECT pc.parent_account_id::text, pa.household_id::text, pc.revoked_at
       FROM parent_credentials pc
       INNER JOIN parent_accounts pa ON pa.id = pc.parent_account_id
       WHERE pc.token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (!row || (row.revoked_at && !options?.allowRevokedCredential)) {
      throw new ApiError(ApiErrorCode.unauthorized, "Invalid or revoked parent token", 401);
    }
    if (!row.revoked_at) {
      await pool.query(`UPDATE parent_credentials SET last_used_at = now() WHERE token_hash = $1`, [tokenHash]);
    }
    return { parentAccountId: row.parent_account_id, householdId: row.household_id };
  }

  const parentMatch = token.match(/^parent:([0-9a-f-]{36})$/i);
  if (parentMatch?.[1]) {
    if (!isStubParentBearerEnabled()) {
      throw new ApiError(ApiErrorCode.unauthorized, "Parent token required", 401);
    }
    const parentAccountId = parseUuid(parentMatch[1]);
    if (!parentAccountId) {
      throw new ApiError(ApiErrorCode.unauthorized, "Unknown parent account", 401);
    }
    const pool = getPool();
    const result = await pool.query<{ household_id: string }>(
      `SELECT household_id::text FROM parent_accounts WHERE id = $1::uuid LIMIT 1`,
      [parentAccountId],
    );
    if (!result.rows[0]) {
      throw new ApiError(ApiErrorCode.unauthorized, "Unknown parent account", 401);
    }
    return { parentAccountId, householdId: result.rows[0].household_id };
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  const pool = getPool();
  const deviceRow = await pool.query(`SELECT id FROM device_credentials WHERE token_hash = $1 LIMIT 1`, [tokenHash]);
  if (deviceRow.rowCount) {
    throw new ApiError(ApiErrorCode.forbidden, "Device token cannot access parent routes", 403);
  }
  throw new ApiError(ApiErrorCode.unauthorized, "Parent token required", 401);
}

export function parseApprovalRequestId(requestId: string): string | null {
  return parseUuid(requestId);
}

export async function bearerMatchesStoredHash(bearerToken: string, storedHex: string): Promise<boolean> {
  const tokenHash = createHash("sha256").update(bearerToken).digest("hex");
  const a = Buffer.from(tokenHash, "hex");
  const b = Buffer.from(storedHex, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}