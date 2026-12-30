import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { config } from "../config.js";
import { ApiError, ApiErrorCode } from "../errors.js";
import { parentConsentStartRateLimitByParent, rateLimitsEnabledForRequest } from "./publicRateLimit.js";

type Bucket = { count: number; resetAt: number };

const parentBuckets = new Map<string, Bucket>();

function maxParentBuckets(): number {
  return Number(
    process.env.PARENT_CONSENT_START_PARENT_BUCKET_MAX ??
      String(config.rateLimit.parentConsentStartParentBucketMax),
  );
}

function evictExpiredParentBuckets(now: number): void {
  for (const [key, bucket] of parentBuckets) {
    if (now >= bucket.resetAt) {
      parentBuckets.delete(key);
    }
  }
}

/** Drop oldest entries until there is room for a new key; never evict `reservedKey`. */
function evictOldestParentBucketsUntilUnderCap(reservedKey: string): void {
  const cap = maxParentBuckets();
  while (parentBuckets.size >= cap) {
    let deleted = false;
    for (const key of parentBuckets.keys()) {
      if (key === reservedKey) {
        continue;
      }
      parentBuckets.delete(key);
      deleted = true;
      break;
    }
    if (!deleted) {
      break;
    }
  }
}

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
  evictExpiredParentBuckets(now);
  let bucket = parentBuckets.get(key);
  const isNewKey = !bucket;
  if (!bucket || now >= bucket.resetAt) {
    if (isNewKey) {
      evictOldestParentBucketsUntilUnderCap(key);
    }
    bucket = { count: 0, resetAt: now + windowMs };
    parentBuckets.set(key, bucket);
  }
  if (bucket.count >= max) {
    // Seconds until the bucket resets — clients read Retry-After on 429.
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    throw new ApiError(
      ApiErrorCode.rateLimited,
      `Rate limit exceeded; retry after ${retryAfterSeconds} seconds`,
      429,
      { "Retry-After": String(retryAfterSeconds) },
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

/** Test-only: observe map size (parity with parent link-code limiter tests). */
export function parentConsentStartParentRateLimitBucketCountForTest(): number {
  if (config.nodeEnv !== "test") {
    return 0;
  }
  return parentBuckets.size;
}

/** Test-only: mark every bucket expired so the next request sweeps them. */
export function expireAllParentConsentStartParentRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  const now = Date.now();
  for (const bucket of parentBuckets.values()) {
    bucket.resetAt = now - 1;
  }
}
