import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

import { config } from "../config.js";
import { ApiError, ApiErrorCode } from "../errors.js";
import { inviteCreateRateLimitByDevice, rateLimitsEnabledForRequest } from "./publicRateLimit.js";

type Bucket = { count: number; resetAt: number };

const deviceBuckets = new Map<string, Bucket>();

function evictExpiredDeviceBuckets(now: number): void {
  for (const [key, bucket] of deviceBuckets) {
    if (now >= bucket.resetAt) {
      deviceBuckets.delete(key);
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

/** Per device token — complements route config.rateLimit (per IP) on POST /v1/invites. */
export async function inviteCreateDeviceRateLimitPreHandler(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (!rateLimitsEnabledForRequest()) {
    return;
  }
  const { max, timeWindow } = inviteCreateRateLimitByDevice();
  const windowMs = windowMsFromSpec(timeWindow);
  const key = deviceKey(request);
  const now = Date.now();
  evictExpiredDeviceBuckets(now);
  let bucket = deviceBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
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
export function resetInviteCreateDeviceRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  deviceBuckets.clear();
}

/** Test-only: observe in-memory map size for eviction coverage. */
export function inviteCreateDeviceRateLimitBucketCountForTest(): number {
  if (config.nodeEnv !== "test") {
    return 0;
  }
  return deviceBuckets.size;
}

/** Test-only: mark every bucket expired so the next request sweeps them. */
export function expireAllInviteCreateDeviceRateLimitBucketsForTest(): void {
  if (config.nodeEnv !== "test") {
    return;
  }
  const now = Date.now();
  for (const bucket of deviceBuckets.values()) {
    bucket.resetAt = now - 1;
  }
}