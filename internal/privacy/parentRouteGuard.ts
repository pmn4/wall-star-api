import type { FastifyReply, FastifyRequest } from "fastify";

import { ApiError, ApiErrorCode } from "../../src/errors.js";

/**
 * Stub: require `Authorization: Bearer parent:<uuid>` until Sign in with Apple lands.
 */
export function requireParentPrincipal(
  request: FastifyRequest,
  _reply: FastifyReply,
): { parentAccountId: string; householdId: string } {
  const auth = request.headers.authorization;
  const match = auth?.match(/^Bearer parent:([0-9a-f-]{36})$/i);
  if (!match) {
    throw new ApiError(ApiErrorCode.unauthorized, "Parent token required", 401);
  }
  // Stub ties parent id to household id for local dev.
  return { parentAccountId: match[1], householdId: match[1] };
}