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

export function rateLimitsEnabledForRequest(): boolean {
  if (config.nodeEnv !== "test") {
    return true;
  }
  return process.env.ENABLE_RATE_LIMITS_IN_TEST === "1";
}

export function inviteCreateRateLimitByIp(): { max: number; timeWindow: string } {
  return {
    max: Number(process.env.INVITE_CREATE_RATE_LIMIT_MAX ?? String(config.rateLimit.inviteCreateMax)),
    timeWindow: process.env.INVITE_CREATE_RATE_LIMIT_WINDOW ?? config.rateLimit.inviteCreateWindow,
  };
}

export function invitePublicReadRateLimit(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX ?? String(config.rateLimit.invitePublicReadMax),
    ),
    timeWindow:
      process.env.INVITE_PUBLIC_READ_RATE_LIMIT_WINDOW ?? config.rateLimit.invitePublicReadWindow,
  };
}

export function inviteCreateRateLimitByDevice(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX ?? String(config.rateLimit.inviteCreateDeviceMax),
    ),
    timeWindow:
      process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_WINDOW ?? config.rateLimit.inviteCreateDeviceWindow,
  };
}

export function parentSessionRateLimitByIp(): { max: number; timeWindow: string } {
  return {
    max: Number(process.env.PARENT_SESSION_RATE_LIMIT_MAX ?? String(config.rateLimit.parentSessionMax)),
    timeWindow: process.env.PARENT_SESSION_RATE_LIMIT_WINDOW ?? config.rateLimit.parentSessionWindow,
  };
}

export function parentConsentStartRateLimitByIp(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.PARENT_CONSENT_START_RATE_LIMIT_MAX ?? String(config.rateLimit.parentConsentStartMax),
    ),
    timeWindow:
      process.env.PARENT_CONSENT_START_RATE_LIMIT_WINDOW ?? config.rateLimit.parentConsentStartWindow,
  };
}

export function parentConsentStartRateLimitByParent(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX ??
        String(config.rateLimit.parentConsentStartParentMax),
    ),
    timeWindow:
      process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_WINDOW ??
      config.rateLimit.parentConsentStartParentWindow,
  };
}

export function parentLinkCodeRateLimitByIp(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX ?? String(config.rateLimit.parentLinkCodeMax),
    ),
    timeWindow:
      process.env.PARENT_LINK_CODE_RATE_LIMIT_WINDOW ?? config.rateLimit.parentLinkCodeWindow,
  };
}

export function parentLinkCodeRateLimitByDevice(): { max: number; timeWindow: string } {
  return {
    max: Number(
      process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX ??
        String(config.rateLimit.parentLinkCodeDeviceMax),
    ),
    timeWindow:
      process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_WINDOW ??
      config.rateLimit.parentLinkCodeDeviceWindow,
  };
}

export async function registerPublicRateLimitPlugin(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    allowList: () => !rateLimitsEnabledForRequest(),
    addHeadersOnExceeding: { "x-ratelimit-limit": true, "x-ratelimit-remaining": true },
    addHeaders: {
      "x-ratelimit-limit": true,
      "x-ratelimit-remaining": true,
      "x-ratelimit-reset": true,
      "retry-after": true,
    },
    errorResponseBuilder: (_request, context) => {
      const retryAfterSeconds = Math.max(1, Math.ceil(context.ttl / 1000));
      return new ApiError(
        ApiErrorCode.rateLimited,
        `Rate limit exceeded; retry after ${retryAfterSeconds} seconds`,
        429,
        { "Retry-After": String(retryAfterSeconds) },
      );
    },
  });
}
