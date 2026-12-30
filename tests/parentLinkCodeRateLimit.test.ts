import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FastifyReply, FastifyRequest } from "fastify";
import { ApiError } from "../src/errors.js";

import {
  expireAllParentLinkCodeDeviceRateLimitBucketsForTest,
  parentLinkCodeDeviceRateLimitBucketCountForTest,
  parentLinkCodeDeviceRateLimitPreHandler,
  resetParentLinkCodeDeviceRateLimitBucketsForTest,
} from "../src/middleware/parentLinkCodeRateLimit.js";

function mockRequest(bearerToken: string): FastifyRequest {
  return {
    headers: { authorization: `Bearer ${bearerToken}` },
    ip: "127.0.0.1",
  } as FastifyRequest;
}

const mockReply = {} as FastifyReply;

describe("parentLinkCodeDeviceRateLimitPreHandler", () => {
  beforeEach(() => {
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX = "100";
    resetParentLinkCodeDeviceRateLimitBucketsForTest();
  });

  afterEach(() => {
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX;
    delete process.env.PARENT_LINK_CODE_DEVICE_BUCKET_MAX;
    resetParentLinkCodeDeviceRateLimitBucketsForTest();
  });

  it("evicts expired device buckets so the map does not grow without bound", async () => {
    const tokens = ["wst_token_a", "wst_token_b", "wst_token_c"];
    for (const token of tokens) {
      await parentLinkCodeDeviceRateLimitPreHandler(mockRequest(token), mockReply);
    }
    expect(parentLinkCodeDeviceRateLimitBucketCountForTest()).toBe(3);

    expireAllParentLinkCodeDeviceRateLimitBucketsForTest();

    await parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_token_d"), mockReply);
    expect(parentLinkCodeDeviceRateLimitBucketCountForTest()).toBe(1);
  });

  it("enforces a hard bucket cap by evicting oldest entries and still rate-limits the current key", async () => {
    process.env.PARENT_LINK_CODE_DEVICE_BUCKET_MAX = "2";
    process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX = "1";

    await parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_cap_a"), mockReply);
    await parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_cap_b"), mockReply);
    expect(parentLinkCodeDeviceRateLimitBucketCountForTest()).toBe(2);

    // New device evicts the oldest bucket (cap_a) but must not fail open on cap_c.
    await parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_cap_c"), mockReply);
    expect(parentLinkCodeDeviceRateLimitBucketCountForTest()).toBe(2);

    // Cap hit — still enforce the limit on the key we just tracked (~Nas: never fail open).
    await expect(
      parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_cap_c"), mockReply),
    ).rejects.toBeInstanceOf(ApiError);

    // Oldest key was evicted; a fresh bucket allows one more hit before limiting again.
    await parentLinkCodeDeviceRateLimitPreHandler(mockRequest("wst_cap_a"), mockReply);
    expect(parentLinkCodeDeviceRateLimitBucketCountForTest()).toBe(2);
  });
});