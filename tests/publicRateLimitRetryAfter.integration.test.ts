import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { resetParentConsentRateLimitBucketsForTest } from "../src/middleware/parentConsentRateLimit.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";

const CONSENT_START_WINDOW_SECONDS = 60;

describe("public per-IP rate limit Retry-After (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    skip = !(await requireIntegrationDatabase());
    if (skip) {
      return;
    }
    // Route config.rateLimit is fixed when routes register — set limits before buildApp().
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PARENT_CONSENT_START_RATE_LIMIT_MAX = "1";
    process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX = "100";
    app = await buildApp();
  });

  afterEach(() => {
    resetParentConsentRateLimitBucketsForTest();
  });

  afterAll(async () => {
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.PARENT_CONSENT_START_RATE_LIMIT_MAX;
    delete process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX;
    if (app) {
      await app.close();
    }
  });

  it("POST /v1/parent/consent/start returns Retry-After on per-IP 429", async () => {
    if (skip) {
      return;
    }

    const pool = getPool();
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Rate Kid", age_band: "teen" },
    });
    expect(claim.statusCode).toBe(201);
    const { household_id } = claim.json() as { household_id: string };
    const { parentToken } = await insertParentWithWspToken(pool, household_id, { coppaVerified: true });

    const body = {
      channel: "email",
      destination: "parent@example.test",
      adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
    };
    const headers = { authorization: `Bearer ${parentToken}` };

    const first = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers,
      payload: body,
    });
    expect(first.statusCode).not.toBe(429);

    const limited = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers,
      payload: body,
    });
    expect(limited.statusCode).toBe(429);
    const err = limited.json() as { code: string };
    expect(err.code).toBe("rate_limited");

    const retryAfterRaw = limited.headers["retry-after"] ?? limited.headers["Retry-After"];
    expect(retryAfterRaw).toBeTruthy();
    const retryAfter = Number(retryAfterRaw);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(CONSENT_START_WINDOW_SECONDS);
  });
});
