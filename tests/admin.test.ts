import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("admin dashboard auth", () => {
  let app: Awaited<ReturnType<typeof import("../src/app.js").buildApp>>;

  beforeAll(async () => {
    process.env.ADMIN_USERNAME = "test-admin";
    process.env.ADMIN_PASSWORD = "test-password-xy";
    process.env.ADMIN_SESSION_SECRET = "test-session-secret";
    const { buildApp } = await import("../src/app.js");
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves admin favicon without auth", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/favicon.ico" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/x-icon");
    expect(res.rawPayload.length).toBeGreaterThan(100);
  });

  it("rejects /admin/api/stats without a session", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/stats",
      headers: { accept: "application/json" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns stats after login", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/admin/login",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "username=test-admin&password=test-password-xy",
    });
    expect(login.statusCode).toBe(302);
    const cookie = login.headers["set-cookie"];
    expect(cookie).toBeDefined();

    const stats = await app.inject({
      method: "GET",
      url: "/admin/api/stats",
      headers: {
        accept: "application/json",
        cookie: Array.isArray(cookie) ? cookie.join("; ") : String(cookie),
      },
    });
    expect(stats.statusCode).toBe(200);
    const body = stats.json() as {
      service: { uptimeSeconds: number };
      counts: Record<string, number>;
      database: { connected: boolean };
    };
    expect(body.service.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(typeof body.counts.invites).toBe("number");
    expect(typeof body.database.connected).toBe("boolean");
  });
});