import type { FastifyReply, FastifyRequest } from "fastify";

import { requireDevicePrincipal, type DevicePrincipal } from "./deviceToken.js";
import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { ApiError, ApiErrorCode } from "../errors.js";

export type HouseholdPrincipal =
  | ({ kind: "device" } & DevicePrincipal)
  | { kind: "parent"; parentAccountId: string; householdId: string };

function parseBearerToken(request: FastifyRequest): string | null {
  const auth = request.headers.authorization;
  const match = auth?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

/** Parent wsp_ or household member wst_ — rejects unknown bearer shapes like bare device routes. */
export async function requireHouseholdPrincipal(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<HouseholdPrincipal> {
  const token = parseBearerToken(request);
  if (!token) {
    throw new ApiError(ApiErrorCode.unauthorized, "Authorization required", 401);
  }
  const lower = token.toLowerCase();
  if (lower.startsWith("wst_")) {
    return { kind: "device", ...(await requireDevicePrincipal(request)) };
  }
  if (lower.startsWith("wsp_") || lower.startsWith("parent:")) {
    const parent = await requireParentPrincipal(request, reply);
    return { kind: "parent", ...parent };
  }
  throw new ApiError(ApiErrorCode.unauthorized, "Authorization required", 401);
}
