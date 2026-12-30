import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { config } from "../config.js";
import { ApiError, ApiErrorCode } from "../errors.js";
import { parentConsentStartRateLimitByParent, rateLimitsEnabledForRequest } from "./publicRateLimit.js";

type Bucket = { count: number; resetAt: number };

const parentBuckets = new Map<string, Bucket>();

function windowMsFromSpec(spec: string): number {
  const minute = spec.match(/^(\d+)\s*minute/);
  if (minute) {
    return Number(minute[1]) * 60_000;
  }
  return 60_000;
}

function parentKeyFromRequest(request: FastifyRequest): string | null {
  const match = request.headers.authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match?.[1]?.toLowerCase().startsWith("wsp_")) {
    return null;
  }
  return createHash("sha256").update(match[1]).digest("hex");
}

export async function parentConsentStartParentRateLimitPreHandler(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (!rateLimitsEnabledForRequest()) {
    return;
  }
  const key = parentKeyFromRequest(request);
  if (!key) {
    return;
  }
  const { max, timeWindow } = parentConsentStartRateLimitByParent();
  const windowMs = windowMsFromSpec(timeWindow);
  const now = Date.now();
  let bucket = parentBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    parentBuckets.set(key, bucket);
  }
  if (bucket.count >= max) {
    throw new ApiError(
      ApiErrorCode.rateLimited,
      `Rate limit exceeded; retry after ${Math.ceil((bucket.resetAt - now) / 1000)} seconds`,
      429,
    );
  }
  bucket.count += 1;
}

export function resetParentConsentRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  parentBuckets.clear();
}
