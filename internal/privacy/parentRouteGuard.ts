import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { parseUuid } from "../../src/auth/deviceToken.js";
import { getPool } from "../../src/db.js";
import { ApiError, ApiErrorCode } from "../../src/errors.js";

/**
 * Require `Authorization: Bearer parent:<parent_accounts.id>` until Sign in with Apple lands.
 */
export async function requireParentPrincipal(
  request: FastifyRequest,
  _reply: FastifyReply,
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

  const parentMatch = token.match(/^parent:([0-9a-f-]{36})$/i);
  if (!parentMatch?.[1]) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const pool = getPool();
    const deviceRow = await pool.query(`SELECT id FROM device_credentials WHERE token_hash = $1 LIMIT 1`, [
      tokenHash,
    ]);
    if (deviceRow.rowCount) {
      throw new ApiError(ApiErrorCode.forbidden, "Device token cannot access parent routes", 403);
    }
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

export function parseApprovalRequestId(requestId: string): string | null {
  return parseUuid(requestId);
}