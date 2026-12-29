import type { FastifyReply, FastifyRequest } from "fastify";

import { getPool } from "../../src/db.js";
import { ApiError, ApiErrorCode } from "../../src/errors.js";

/**
 * Require `Authorization: Bearer parent:<uuid>` (parent_accounts.id until Sign in with Apple lands).
 */
export async function requireParentPrincipal(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<{ parentAccountId: string; householdId: string }> {
  const auth = request.headers.authorization;
  const match = auth?.match(/^Bearer parent:([0-9a-f-]{36})$/i);
  if (!match?.[1]) {
    throw new ApiError(ApiErrorCode.unauthorized, "Parent token required", 401);
  }
  const parentAccountId = match[1];
  const pool = getPool();
  const result = await pool.query<{ household_id: string }>(
    `SELECT household_id::text FROM parent_accounts WHERE id = $1::uuid LIMIT 1`,
    [parentAccountId],
  );
  const householdId = result.rows[0]?.household_id ?? parentAccountId;
  return { parentAccountId, householdId };
}