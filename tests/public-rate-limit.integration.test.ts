import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";

describe("public API rate limits (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof import("../src/app.js").buildApp>>;
  const prevPublicMax = process.env.PUBLIC_READ_RATE_LIMIT_MAX;

  beforeAll(async () => {
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PUBLIC_READ_RATE_LIMIT_MAX = "3";
    vi.resetModules();
    const { buildApp } = await import("../src/app.js");
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    if (prevPublicMax === undefined) {
      delete process.env.PUBLIC_READ_RATE_LIMIT_MAX;
    } else {
      process.env.PUBLIC_READ_RATE_LIMIT_MAX = prevPublicMax;
    }
    vi.resetModules();
  });

  it("returns 429 rate_limited when anonymous public read limit is exceeded", async () => {
    if (skip) {
      return;
    }
    for (let i = 0; i < 3; i++) {
      const ok = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(ok.statusCode).toBe(200);
    }
    const limited = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(limited.statusCode).toBe(429);
    const body = limited.json() as { code: string; message: string };
    expect(body.code).toBe("rate_limited");
    expect(typeof body.message).toBe("string");
  });
});