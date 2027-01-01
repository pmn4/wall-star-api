import { randomBytes, randomUUID } from "node:crypto";

import type { InjectOptions } from "light-my-request";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";

function testClaimSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Simulate Heroku: one trusted router hop + client IP in X-Forwarded-For. */
const ROUTER_ADDRESS = "10.0.0.1";

describe("public API rate limits (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof import("../src/app.js").buildApp>>;
  const prev = {
    enable: process.env.ENABLE_RATE_LIMITS_IN_TEST,
    publicMax: process.env.PUBLIC_READ_RATE_LIMIT_MAX,
    claimMax: process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX,
  };

  beforeAll(async () => {
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PUBLIC_READ_RATE_LIMIT_MAX = "3";
    process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX = "3";
    vi.resetModules();
    const { buildApp } = await import("../src/app.js");
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    if (prev.publicMax === undefined) {
      delete process.env.PUBLIC_READ_RATE_LIMIT_MAX;
    } else {
      process.env.PUBLIC_READ_RATE_LIMIT_MAX = prev.publicMax;
    }
    if (prev.claimMax === undefined) {
      delete process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX;
    } else {
      process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX = prev.claimMax;
    }
    vi.resetModules();
  });

  function injectFromClient(clientIp: string, options: InjectOptions) {
    return app.inject({
      ...options,
      remoteAddress: ROUTER_ADDRESS,
      headers: {
        ...(options.headers as Record<string, string> | undefined),
        "x-forwarded-for": clientIp,
      },
    });
  }

  it("returns 429 rate_limited when anonymous public read limit is exceeded", async () => {
    if (skip) {
      return;
    }
    const clientIp = "203.0.113.10";
    for (let i = 0; i < 3; i++) {
      const ok = await injectFromClient(clientIp, { method: "GET", url: "/v1/bootstrap" });
      expect(ok.statusCode).toBe(200);
    }
    const limited = await injectFromClient(clientIp, { method: "GET", url: "/v1/bootstrap" });
    expect(limited.statusCode).toBe(429);
    const body = limited.json() as { code: string; message: string };
    expect(body.code).toBe("rate_limited");
  });

  it("returns 429 on POST /v1/households/me/players when claim limit is exceeded", async () => {
    if (skip) {
      return;
    }
    const clientIp = "203.0.113.55";
    const installId = randomUUID();
    const host = await injectFromClient(clientIp, {
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Rate Host", age_band: "teen", device_install_id: installId },
    });
    expect(host.statusCode).toBe(201);
    const hostBody = host.json() as { device_token: string };
    const payloadBase = {
      age_band: "teen" as const,
      device_install_id: installId,
    };
    // Same max/window as onboarding claim; bucket is per-route (3 allowed, 4th is limited).
    for (let i = 0; i < 3; i++) {
      const ok = await injectFromClient(clientIp, {
        method: "POST",
        url: "/v1/households/me/players",
        headers: { authorization: `Bearer ${hostBody.device_token}` },
        payload: { ...payloadBase, display_name: `Rate Sibling ${i}` },
      });
      expect(ok.statusCode).toBe(201);
    }
    const limited = await injectFromClient(clientIp, {
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${hostBody.device_token}` },
      payload: { ...payloadBase, display_name: "Rate Sibling blocked" },
    });
    expect(limited.statusCode).toBe(429);
    expect((limited.json() as { code: string }).code).toBe("rate_limited");
  });

  it("returns 429 on POST /v1/onboarding/claim when claim limit is exceeded", async () => {
    if (skip) {
      return;
    }
    const clientIp = "203.0.113.44";
    const payload = {
      display_name: "Rate Limit Claim",
      age_band: "teen" as const,
    };
    for (let i = 0; i < 3; i++) {
      const ok = await injectFromClient(clientIp, {
        method: "POST",
        url: "/v1/onboarding/claim",
        payload: { ...payload, device_install_id: randomUUID() },
      });
      expect(ok.statusCode).toBe(201);
    }
    const limited = await injectFromClient(clientIp, {
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { ...payload, device_install_id: randomUUID(), claim_secret: testClaimSecret() },
    });
    expect(limited.statusCode).toBe(429);
    expect((limited.json() as { code: string }).code).toBe("rate_limited");
    expect(limited.headers["x-ratelimit-limit"]).toBeDefined();
  });

  it("uses distinct buckets per distinct client IPs behind trustProxy", async () => {
    if (skip) {
      return;
    }
    for (const ip of ["198.51.100.1", "198.51.100.2"]) {
      for (let i = 0; i < 3; i++) {
        const res = await injectFromClient(ip, { method: "GET", url: "/v1/bootstrap" });
        expect(res.statusCode).toBe(200);
      }
      const limited = await injectFromClient(ip, { method: "GET", url: "/v1/bootstrap" });
      expect(limited.statusCode).toBe(429);
    }
  });

  it("returns 429 on POST /v1/onboarding/claim at the default limit of 30/min", async () => {
    if (skip) {
      return;
    }
    const priorClaimMax = process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX;
    const priorEnable = process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX;
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const defaultApp = await buildFresh();

    try {
      const clientIp = "203.0.113.91";
      const payload = {
        display_name: "Default Limit Claim",
        age_band: "teen" as const,
      };
      for (let i = 0; i < 30; i++) {
        const ok = await defaultApp.inject({
          method: "POST",
          url: "/v1/onboarding/claim",
          remoteAddress: ROUTER_ADDRESS,
          headers: { "x-forwarded-for": clientIp },
          payload: { ...payload, device_install_id: randomUUID() },
        });
        expect(ok.statusCode).toBe(201);
      }
      const limited = await defaultApp.inject({
        method: "POST",
        url: "/v1/onboarding/claim",
        remoteAddress: ROUTER_ADDRESS,
        headers: { "x-forwarded-for": clientIp },
        payload: { ...payload, device_install_id: randomUUID(), claim_secret: testClaimSecret() },
      });
      expect(limited.statusCode).toBe(429);
      expect((limited.json() as { code: string }).code).toBe("rate_limited");
    } finally {
      await defaultApp.close();
      if (priorClaimMax === undefined) {
        delete process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX;
      } else {
        process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX = priorClaimMax;
      }
      if (priorEnable === undefined) {
        delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
      } else {
        process.env.ENABLE_RATE_LIMITS_IN_TEST = priorEnable;
      }
      vi.resetModules();
    }
  });

  it("does not reset bucket when a spoofed leftmost X-Forwarded-For entry is added", async () => {
    if (skip) {
      return;
    }
    const realClient = "203.0.113.77";
    for (let i = 0; i < 3; i++) {
      await injectFromClient(realClient, { method: "GET", url: "/v1/bootstrap" });
    }
    const spoofed = await app.inject({
      method: "GET",
      url: "/v1/bootstrap",
      remoteAddress: ROUTER_ADDRESS,
      headers: { "x-forwarded-for": `198.18.0.1, ${realClient}` },
    });
    expect(spoofed.statusCode).toBe(429);

    const stillLimited = await injectFromClient(realClient, { method: "GET", url: "/v1/bootstrap" });
    expect(stillLimited.statusCode).toBe(429);
  });
});
