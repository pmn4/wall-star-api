import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";

import { config } from "../config.js";
import { ApiError, ApiErrorCode } from "../errors.js";

/** Documented in ROUTES.md — anonymous public reads + onboarding claim. */
export function publicReadRateLimit(): { max: number; timeWindow: string } {
  return {
    max: Number(process.env.PUBLIC_READ_RATE_LIMIT_MAX ?? String(config.rateLimit.publicReadMax)),
    timeWindow: process.env.PUBLIC_READ_RATE_LIMIT_WINDOW ?? config.rateLimit.publicReadWindow,
  };
}

export function onboardingClaimRateLimit(): { max: number; timeWindow: string } {
  return {
    max: Number(process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX ?? String(config.rateLimit.onboardingClaimMax)),
    timeWindow: process.env.ONBOARDING_CLAIM_RATE_LIMIT_WINDOW ?? config.rateLimit.onboardingClaimWindow,
  };
}

export function communityMutationRateLimit(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX ?? String(config.rateLimit.communityMutationMax),
    ),
    timeWindow:
      process.env.COMMUNITY_MUTATION_RATE_LIMIT_WINDOW ?? config.rateLimit.communityMutationWindow,
  };
}

function rateLimitsEnabledForRequest(): boolean {
  if (config.nodeEnv !== "test") {
    return true;
  }
  return process.env.ENABLE_RATE_LIMITS_IN_TEST === "1";
}

export async function registerPublicRateLimitPlugin(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    allowList: () => !rateLimitsEnabledForRequest(),
    addHeadersOnExceeding: { "x-ratelimit-limit": true, "x-ratelimit-remaining": true },
    addHeaders: { "x-ratelimit-limit": true, "x-ratelimit-remaining": true, "x-ratelimit-reset": true },
    errorResponseBuilder: (_request, context) =>
      new ApiError(
        ApiErrorCode.rateLimited,
        `Rate limit exceeded; retry after ${Math.ceil(context.ttl / 1000)} seconds`,
        429,
      ),
  });
}