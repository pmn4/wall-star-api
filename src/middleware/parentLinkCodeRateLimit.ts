import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { config } from "../config.js";
import { ApiError, ApiErrorCode } from "../errors.js";
import { parentLinkCodeRateLimitByDevice, rateLimitsEnabledForRequest } from "./publicRateLimit.js";

// Reuse the same in-memory bucket pattern as invite create (separate map for parent link codes).
type Bucket = { count: number; resetAt: number };

const deviceBuckets = new Map<string, Bucket>();

function maxDeviceBuckets(): number {
  return Number(
    process.env.PARENT_LINK_CODE_DEVICE_BUCKET_MAX ??
      String(config.rateLimit.parentLinkCodeDeviceBucketMax),
  );
}

function evictExpiredDeviceBuckets(now: number): void {
  for (const [key, bucket] of deviceBuckets) {
    if (now >= bucket.resetAt) {
      deviceBuckets.delete(key);
    }
  }
}

/** Drop oldest entries until there is room for a new key; never evict `reservedKey`. */
function evictOldestDeviceBucketsUntilUnderCap(reservedKey: string): void {
  const cap = maxDeviceBuckets();
  while (deviceBuckets.size >= cap) {
    let deleted = false;
    for (const key of deviceBuckets.keys()) {
      if (key === reservedKey) {
        continue;
      }
      deviceBuckets.delete(key);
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

function deviceKey(request: FastifyRequest): string {
  const match = request.headers.authorization?.match(/^Bearer\s+(\S+)$/i);
  if (match?.[1]) {
    return createHash("sha256").update(match[1]).digest("hex");
  }
  return `missing:${request.ip}`;
}

/** Per device token on POST /v1/households/me/parent-link-code (complements per-IP route limit). */
export async function parentLinkCodeDeviceRateLimitPreHandler(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (!rateLimitsEnabledForRequest()) {
    return;
  }
  const { max, timeWindow } = parentLinkCodeRateLimitByDevice();
  const windowMs = windowMsFromSpec(timeWindow);
  const key = deviceKey(request);
  const now = Date.now();
  evictExpiredDeviceBuckets(now);
  let bucket = deviceBuckets.get(key);
  const isNewKey = !bucket;
  if (!bucket || now >= bucket.resetAt) {
    if (isNewKey) {
      evictOldestDeviceBucketsUntilUnderCap(key);
    }
    bucket = { count: 0, resetAt: now + windowMs };
    deviceBuckets.set(key, bucket);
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

/** Test-only: reset device buckets between cases that toggle limits. */
export function resetParentLinkCodeDeviceRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  deviceBuckets.clear();
}

/** Test-only: observe map size (keeps parity with invite limiter tests). */
export function parentLinkCodeDeviceRateLimitBucketCountForTest(): number {
  if (config.nodeEnv !== "test") {
    return 0;
  }
  return deviceBuckets.size;
}

/** Test-only: mark every bucket expired so the next request sweeps them. */
export function expireAllParentLinkCodeDeviceRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  const now = Date.now();
  for (const bucket of deviceBuckets.values()) {
    bucket.resetAt = now - 1;
  }
}
