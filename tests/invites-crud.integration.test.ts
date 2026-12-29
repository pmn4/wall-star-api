import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { resetInviteCreateDeviceRateLimitBucketsForTest } from "../src/middleware/inviteCreateRateLimit.js";
import { getPool } from "../src/db.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const ROUTER_ADDRESS = "10.0.0.1";
const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";

describe("invite list/create + privacy (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const prevRate = {
    enable: process.env.ENABLE_RATE_LIMITS_IN_TEST,
    inviteMax: process.env.INVITE_CREATE_RATE_LIMIT_MAX,
    inviteDeviceMax: process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX,
  };

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
    if (prevRate.enable === undefined) {
      delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    } else {
      process.env.ENABLE_RATE_LIMITS_IN_TEST = prevRate.enable;
    }
    if (prevRate.inviteMax === undefined) {
      delete process.env.INVITE_CREATE_RATE_LIMIT_MAX;
    } else {
      process.env.INVITE_CREATE_RATE_LIMIT_MAX = prevRate.inviteMax;
    }
    if (prevRate.inviteDeviceMax === undefined) {
      delete process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX;
    } else {
      process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX = prevRate.inviteDeviceMax;
    }
    vi.resetModules();
  });

  async function teenClaim(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "teen", device_install_id: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; household_id: string; device_token: string };
  }

  it("GET /v1/invites without token returns 401", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: "/v1/invites" });
    expect(res.statusCode).toBe(401);
    expect((res.json() as { code: string }).code).toBe("unauthorized");
  });

  it("POST /v1/invites with bad token returns 401", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: "Bearer wst_not_a_real_token" },
      payload: { game_id: "game-team-wed" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("lists only the authenticated household invites and resolves inviter alias", async () => {
    if (skip) {
      return;
    }
    const claim = await teenClaim("Test Invite Lister");
    const create = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID, max_uses: 5 },
    });
    expect(create.statusCode).toBe(201);
    const created = create.json() as { invite: Record<string, unknown> };
    expect(typeof created.invite.code).toBe("string");
    expect(created.invite.inviter_name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expectNoPrivateIdentityFields(created, "Test Invite Lister");

    const list = await app.inject({
      method: "GET",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${claim.device_token}` },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { invites: Array<Record<string, unknown>> };
    expect(body.invites.some((i) => i.code === created.invite.code)).toBe(true);
    expect(body.invites.some((i) => i.code === "WOLVES26")).toBe(false);
    expectNoPrivateIdentityFields(body, "Test Invite Lister");

    const other = await teenClaim("Test Other Household");
    const otherList = await app.inject({
      method: "GET",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${other.device_token}` },
    });
    expect(otherList.statusCode).toBe(200);
    const otherBody = otherList.json() as { invites: Array<Record<string, unknown>> };
    expect(otherBody.invites.some((i) => i.code === created.invite.code)).toBe(false);
  });

  it("public resolve never returns Maya R. or claim display names", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: "/v1/invites/resolve/WOLVES26" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { invite: { inviter_name: string | null } };
    expect(body.invite.inviter_name).not.toBe("Maya R.");
    expectNoPrivateIdentityFields(body);
  });

  it("rejects claim at max_uses and allows one success at max_uses - 1", async () => {
    if (skip) {
      return;
    }
    const host = await teenClaim("Test Invite Host Max");
    const created = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${host.device_token}` },
      payload: { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID, max_uses: 1 },
    });
    expect(created.statusCode).toBe(201);
    const code = (created.json() as { invite: { code: string } }).invite.code;

    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Max Uses Guest One",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code,
      },
    });
    expect(first.statusCode).toBe(201);

    const exhausted = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Max Uses Guest Two",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code,
      },
    });
    expect(exhausted.statusCode).toBe(410);
    expect((exhausted.json() as { code: string }).code).toBe("invite_expired");

    const host2 = await teenClaim("Test Invite Host Almost");
    const created2 = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${host2.device_token}` },
      payload: { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID, max_uses: 2 },
    });
    const code2 = (created2.json() as { invite: { code: string } }).invite.code;
    const ok1 = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Almost Guest One",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code2,
      },
    });
    expect(ok1.statusCode).toBe(201);
    const ok2 = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Almost Guest Two",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code2,
      },
    });
    expect(ok2.statusCode).toBe(201);
    const fail = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Almost Guest Two",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code2,
      },
    });
    expect(fail.statusCode).toBe(410);
  });

  it("returns 410 on resolve when use_count reached max_uses", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const code = `TSTMAX${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
    const host = await teenClaim("Test Resolve Exhausted");
    await pool.query(
      `INSERT INTO invites (code, household_id, community_id, max_uses, use_count, created_by_player_profile_id)
       VALUES ($1, $2::uuid, $3::uuid, 1, 1, $4::uuid)`,
      [code, host.household_id, WOLVES_COMMUNITY_ID, host.player_profile_id],
    );
    const res = await app.inject({ method: "GET", url: `/v1/invites/resolve/${code}` });
    expect(res.statusCode).toBe(410);
    expectNoPrivateIdentityFields(res.json());
  });

  it("returns 429 rate_limited when invite create limits are exceeded", async () => {
    if (skip) {
      return;
    }
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_CREATE_RATE_LIMIT_MAX = "2";
    process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX = "2";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();
    try {
      resetInviteCreateDeviceRateLimitBucketsForTest();
      const claim = await teenClaim("Test Invite Rate");
      const auth = { authorization: `Bearer ${claim.device_token}` };
      const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
      const ip = "203.0.113.201";
      for (let i = 0; i < 2; i++) {
        const ok = await limitedApp.inject({
          method: "POST",
          url: "/v1/invites",
          remoteAddress: ROUTER_ADDRESS,
          headers: { ...auth, "x-forwarded-for": ip },
          payload,
        });
        expect(ok.statusCode).toBe(201);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: "/v1/invites",
        remoteAddress: ROUTER_ADDRESS,
        headers: { ...auth, "x-forwarded-for": ip },
        payload,
      });
      expect(limited.statusCode).toBe(429);
      expect((limited.json() as { code: string }).code).toBe("rate_limited");
    } finally {
      await limitedApp.close();
    }
  });
});