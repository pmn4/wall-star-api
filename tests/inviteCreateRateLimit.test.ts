import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FastifyReply, FastifyRequest } from "fastify";

import {
  expireAllInviteCreateDeviceRateLimitBucketsForTest,
  inviteCreateDeviceRateLimitBucketCountForTest,
  inviteCreateDeviceRateLimitPreHandler,
  resetInviteCreateDeviceRateLimitBucketsForTest,
} from "../src/middleware/inviteCreateRateLimit.js";

function mockRequest(bearerToken: string): FastifyRequest {
  return {
    headers: { authorization: `Bearer ${bearerToken}` },
    ip: "127.0.0.1",
  } as FastifyRequest;
}

const mockReply = {} as FastifyReply;

describe("inviteCreateDeviceRateLimitPreHandler", () => {
  beforeEach(() => {
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX = "100";
    resetInviteCreateDeviceRateLimitBucketsForTest();
  });

  afterEach(() => {
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX;
    resetInviteCreateDeviceRateLimitBucketsForTest();
  });

  it("evicts expired device buckets so the map does not grow without bound", async () => {
    const tokens = ["wst_token_a", "wst_token_b", "wst_token_c"];
    for (const token of tokens) {
      await inviteCreateDeviceRateLimitPreHandler(mockRequest(token), mockReply);
    }
    expect(inviteCreateDeviceRateLimitBucketCountForTest()).toBe(3);

    expireAllInviteCreateDeviceRateLimitBucketsForTest();

    await inviteCreateDeviceRateLimitPreHandler(mockRequest("wst_token_d"), mockReply);
    expect(inviteCreateDeviceRateLimitBucketCountForTest()).toBe(1);
  });
});