import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FastifyReply, FastifyRequest } from "fastify";
import { ApiError } from "../src/errors.js";

import {
  expireAllParentConsentStartParentRateLimitBucketsForTest,
  parentConsentStartParentRateLimitBucketCountForTest,
  parentConsentStartParentRateLimitPreHandler,
  resetParentConsentRateLimitBucketsForTest,
} from "../src/middleware/parentConsentRateLimit.js";

function mockParentRequest(wspToken: string): FastifyRequest {
  return {
    headers: { authorization: `Bearer ${wspToken}` },
    ip: "127.0.0.1",
  } as FastifyRequest;
}

const mockReply = {} as FastifyReply;

describe("parentConsentStartParentRateLimitPreHandler", () => {
  beforeEach(() => {
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX = "100";
    resetParentConsentRateLimitBucketsForTest();
  });

  afterEach(() => {
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX;
    delete process.env.PARENT_CONSENT_START_PARENT_BUCKET_MAX;
    resetParentConsentRateLimitBucketsForTest();
  });

  it("evicts expired parent buckets so the map does not grow without bound", async () => {
    const tokens = ["wsp_token_a", "wsp_token_b", "wsp_token_c"];
    for (const token of tokens) {
      await parentConsentStartParentRateLimitPreHandler(mockParentRequest(token), mockReply);
    }
    expect(parentConsentStartParentRateLimitBucketCountForTest()).toBe(3);

    expireAllParentConsentStartParentRateLimitBucketsForTest();

    await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_token_d"), mockReply);
    expect(parentConsentStartParentRateLimitBucketCountForTest()).toBe(1);
  });

  it("enforces a hard bucket cap by evicting oldest entries and still rate-limits the current key", async () => {
    process.env.PARENT_CONSENT_START_PARENT_BUCKET_MAX = "2";
    process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX = "1";

    await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_cap_a"), mockReply);
    await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_cap_b"), mockReply);
    expect(parentConsentStartParentRateLimitBucketCountForTest()).toBe(2);

    // New parent evicts the oldest bucket (~Nas: cap the map, never fail open).
    await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_cap_c"), mockReply);
    expect(parentConsentStartParentRateLimitBucketCountForTest()).toBe(2);

    let rateLimited: unknown;
    try {
      await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_cap_c"), mockReply);
    } catch (err) {
      rateLimited = err;
    }
    expect(rateLimited).toBeInstanceOf(ApiError);
    const apiErr = rateLimited as ApiError;
    expect(apiErr.statusCode).toBe(429);
    const retryAfter = Number(apiErr.headers?.["Retry-After"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);

    await parentConsentStartParentRateLimitPreHandler(mockParentRequest("wsp_cap_a"), mockReply);
    expect(parentConsentStartParentRateLimitBucketCountForTest()).toBe(2);
  });
});
