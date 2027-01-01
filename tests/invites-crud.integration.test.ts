import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { resetInviteCreateDeviceRateLimitBucketsForTest } from "../src/middleware/inviteCreateRateLimit.js";
import * as generateInviteCode from "../src/invites/generateInviteCode.js";
import { insertInvite } from "../src/invites/createInvite.js";
import { getPool } from "../src/db.js";
import {
  armTestGeneratedAliasQueueForTests,
  clearTestGeneratedAliasQueueForTests,
} from "../src/games/leaderboardAlias.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const ROUTER_ADDRESS = "10.0.0.1";
const WOLVES_SLUG = "wolves";
const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";
const GAME_BEAT_THE_CLOCK_ID = "d4444444-4444-4444-8444-444444444444";

async function joinWolvesCommunity(
  targetApp: Awaited<ReturnType<typeof buildApp>>,
  deviceToken: string,
): Promise<void> {
  const res = await targetApp.inject({
    method: "POST",
    url: `/v1/communities/${WOLVES_SLUG}/join`,
    headers: { authorization: `Bearer ${deviceToken}` },
  });
  expect(res.statusCode).toBe(200);
}

async function countIdempotencyRowsForInviteRoutes(pool: ReturnType<typeof getPool>): Promise<number> {
  const res = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM idempotency_keys
     WHERE route LIKE '%/v1/invites%'`,
  );
  return Number(res.rows[0]?.count ?? 0);
}

describe("invite list/create + privacy (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const prevRate = {
    enable: process.env.ENABLE_RATE_LIMITS_IN_TEST,
    inviteMax: process.env.INVITE_CREATE_RATE_LIMIT_MAX,
    inviteDeviceMax: process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX,
    invitePublicMax: process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX,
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
    if (prevRate.invitePublicMax === undefined) {
      delete process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX;
    } else {
      process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX = prevRate.invitePublicMax;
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

  it("returns validation_error for malformed create bodies", async () => {
    if (skip) {
      return;
    }
    const claim = await teenClaim("Test Malformed Create");
    const auth = { authorization: `Bearer ${claim.device_token}` };
    const cases: Array<{ payload: unknown; label: string }> = [
      { payload: { game_id: 99 }, label: "game_id number" },
      { payload: { game_id: "game-team-wed", max_uses: "10" }, label: "max_uses string" },
      { payload: { game_id: "game-team-wed", community_id: "not-a-uuid" }, label: "bad community_id" },
      { payload: { game_id: "game-team-wed", expires_at: 123 }, label: "expires_at number" },
      { payload: { game_id: "game-team-wed", max_uses: 9_007_199_254_740_991 }, label: "max_uses too large" },
    ];
    for (const { payload } of cases) {
      const res = await app.inject({ method: "POST", url: "/v1/invites", headers: auth, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });

  it("creates invite when first generated alias hits display-name unique collision inside transaction", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const blocker = await teenClaim(`Blocker ${randomUUID().slice(0, 6)}`);
    const inviter = await teenClaim(`Inviter ${randomUUID().slice(0, 6)}`);
    let collision = "";
    let unique = "";
    for (let probe = 0; probe < 64; probe++) {
      const suffix = 1000 + Math.floor(Math.random() * 8000);
      const candidate = `Bolt${suffix}`;
      const alternate = `Bolt${suffix + 1}`;
      const taken = await pool.query<{ ok: number }>(
        `SELECT 1 AS ok FROM player_game_leaderboard_names
         WHERE game_id = $1::uuid AND display_name = ANY($2::text[])
         LIMIT 1`,
        [GAME_BEAT_THE_CLOCK_ID, [candidate, alternate]],
      );
      if ((taken.rowCount ?? 0) === 0) {
        collision = candidate;
        unique = alternate;
        break;
      }
    }
    expect(collision).not.toBe("");
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'generated')`,
      [blocker.player_profile_id, GAME_BEAT_THE_CLOCK_ID, collision],
    );
    try {
      armTestGeneratedAliasQueueForTests(inviter.player_profile_id, [collision, unique]);
      await joinWolvesCommunity(app, inviter.device_token);
      const create = await app.inject({
        method: "POST",
        url: "/v1/invites",
        headers: { authorization: `Bearer ${inviter.device_token}` },
        payload: { game_id: "game-team-wed" },
      });
      expect(create.statusCode).toBe(201);
      expect((create.json() as { invite: { inviter_name: string } }).invite.inviter_name).toBe(unique);
    } finally {
      clearTestGeneratedAliasQueueForTests(inviter.player_profile_id);
    }
  });

  it("lists only the authenticated household invites and resolves inviter alias", async () => {
    if (skip) {
      return;
    }
    const claim = await teenClaim("Test Invite Lister");
    await joinWolvesCommunity(app, claim.device_token);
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

  it("legacy seed WOLVES26 has null inviter_name without created_by", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: "/v1/invites/resolve/WOLVES26" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { invite: { inviter_name: string | null } };
    expect(body.invite.inviter_name).toBeNull();
    expectNoPrivateIdentityFields(body);
  });

  it("resolves legacy stored alias rows through leaderboard resolver on public resolve", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const host = await teenClaim("Test Legacy Alias Host");
    const code = `LEG${randomUUID().replace(/-/g, "").toUpperCase()}`;
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [host.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true)
       ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [host.player_profile_id],
    );
    const legacyLabel = `LegacyWrong${randomUUID().slice(0, 8)}`;
    await pool.query(
      `DELETE FROM player_game_leaderboard_names
       WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
      [host.player_profile_id, GAME_BEAT_THE_CLOCK_ID],
    );
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [host.player_profile_id, GAME_BEAT_THE_CLOCK_ID, legacyLabel],
    );
    const session = await pool.query<{ id: string }>(
      `INSERT INTO game_sessions (player_profile_id, game_id) VALUES ($1::uuid, $2::uuid) RETURNING id::text`,
      [host.player_profile_id, GAME_BEAT_THE_CLOCK_ID],
    );
    const sessionId = session.rows[0]!.id;
    await pool.query(
      `INSERT INTO set_records (client_set_id, game_session_id, rep_count, published_to_leaderboard)
       VALUES ($1::uuid, $2::uuid, 8, true)`,
      [randomUUID(), sessionId],
    );
    await pool.query(
      `INSERT INTO invites (code, household_id, community_id, max_uses, created_by_player_profile_id)
       VALUES ($1, $2::uuid, $3::uuid, 5, $4::uuid)`,
      [code, host.household_id, WOLVES_COMMUNITY_ID, host.player_profile_id],
    );

    const res = await app.inject({ method: "GET", url: `/v1/invites/resolve/${code}` });
    expect(res.statusCode).toBe(200);
    const name = (res.json() as { invite: { inviter_name: string } }).invite.inviter_name;
    expect(name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expect(name).not.toBe(legacyLabel);
    expect(name).not.toBe("Maya R.");
  });

  it("rejects claim at max_uses and allows one success at max_uses - 1", async () => {
    if (skip) {
      return;
    }
    const host = await teenClaim("Test Invite Host Max");
    await joinWolvesCommunity(app, host.device_token);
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
    await joinWolvesCommunity(app, host2.device_token);
    const created2 = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${host2.device_token}` },
      payload: { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID, max_uses: 2 },
    });
    const code2 = (created2.json() as { invite: { code: string } }).invite.code;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/onboarding/claim",
          payload: {
            display_name: "Test Almost Guest One",
            age_band: "teen",
            device_install_id: randomUUID(),
            invite_code: code2,
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/onboarding/claim",
          payload: {
            display_name: "Test Almost Guest Two",
            age_band: "teen",
            device_install_id: randomUUID(),
            invite_code: code2,
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/onboarding/claim",
          payload: {
            display_name: "Test Almost Guest Three",
            age_band: "teen",
            device_install_id: randomUUID(),
            invite_code: code2,
          },
        })
      ).statusCode,
    ).toBe(410);
  });

  it("treats expires_at equal to now as expired on resolve", async () => {
    if (skip) {
      return;
    }
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixed = new Date("2026-08-15T18:30:00.000Z");
    vi.setSystemTime(fixed);
    const pool = getPool();
    const code = `EXPIR${randomUUID().replace(/-/g, "").toUpperCase()}`;
    const host = await teenClaim("Test Expiry Boundary");
    await pool.query(
      `INSERT INTO invites (code, household_id, community_id, max_uses, expires_at, created_by_player_profile_id)
       VALUES ($1, $2::uuid, $3::uuid, 5, $4::timestamptz, $5::uuid)`,
      [code, host.household_id, WOLVES_COMMUNITY_ID, fixed, host.player_profile_id],
    );
    const res = await app.inject({ method: "GET", url: `/v1/invites/resolve/${code}` });
    expect(res.statusCode).toBe(410);
    vi.useRealTimers();
  });

  it("returns 410 on resolve when use_count reached max_uses", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const code = `TSTMAX${randomUUID().replace(/-/g, "").toUpperCase()}`;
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

  it("retries invite code insert after unique collision", async () => {
    if (skip) {
      return;
    }
    const host = await teenClaim("Test Code Collision");
    const uniqueCode = `UNIQ${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
    const spy = vi
      .spyOn(generateInviteCode, "generateInviteCode")
      .mockReturnValueOnce("WOLVES26")
      .mockReturnValueOnce(uniqueCode);
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await insertInvite(client, {
        householdId: host.household_id,
        createdByPlayerProfileId: host.player_profile_id,
        maxUses: 5,
        expiresAt: null,
        resolvedTarget: { communityId: WOLVES_COMMUNITY_ID, gameId: GAME_BEAT_THE_CLOCK_ID },
      });
      await client.query("ROLLBACK");
      expect("error" in result).toBe(false);
      if ("row" in result) {
        expect(result.row.code).toBe(uniqueCode);
      }
    } finally {
      spy.mockRestore();
      client.release();
    }
  });

  it("does not write idempotency_keys rows for invite create or retry", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const before = await countIdempotencyRowsForInviteRoutes(pool);
    const owner = await teenClaim("Test Idem Cache Rows");
    await joinWolvesCommunity(app, owner.device_token);
    const idemKey = `idem-${randomUUID()}`;
    const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
    const create = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}`, "idempotency-key": idemKey },
      payload,
    });
    expect(create.statusCode).toBe(201);
    expect(create.headers["idempotency-replayed"]).toBeUndefined();
    expect(await countIdempotencyRowsForInviteRoutes(pool)).toBe(before);

    const inviteId = (create.json() as { invite: { id: string } }).invite.id;
    const retryKey = `idem-retry-${randomUUID()}`;
    const retry = await app.inject({
      method: "POST",
      url: `/v1/invites/${inviteId}/retry`,
      headers: { "idempotency-key": retryKey },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.headers["idempotency-replayed"]).toBeUndefined();
    expect(await countIdempotencyRowsForInviteRoutes(pool)).toBe(before);
  });

  it("does not replay invite create via Idempotency-Key without token or with another device token", async () => {
    if (skip) {
      return;
    }
    const owner = await teenClaim("Test Idem Owner");
    await joinWolvesCommunity(app, owner.device_token);
    const idemKey = `idem-${randomUUID()}`;
    const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
    const first = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}`, "idempotency-key": idemKey },
      payload,
    });
    expect(first.statusCode).toBe(201);
    const secretCode = (first.json() as { invite: { code: string } }).invite.code;
    expect(first.headers["idempotency-replayed"]).toBeUndefined();

    const noAuth = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { "idempotency-key": idemKey },
      payload,
    });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.headers["idempotency-replayed"]).toBeUndefined();
    expect(JSON.stringify(noAuth.json())).not.toContain(secretCode);

    const other = await teenClaim("Test Idem Other");
    await joinWolvesCommunity(app, other.device_token);
    const otherRes = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${other.device_token}`, "idempotency-key": idemKey },
      payload,
    });
    expect(otherRes.statusCode).toBe(201);
    expect(otherRes.headers["idempotency-replayed"]).toBeUndefined();
    const codeB = (otherRes.json() as { invite: { code: string } }).invite.code;
    expect(codeB).not.toBe(secretCode);
  });

  it("does not replay invite create via Idempotency-Key when the device token is revoked", async () => {
    if (skip) {
      return;
    }
    const owner = await teenClaim("Test Revoked Idem");
    await joinWolvesCommunity(app, owner.device_token);
    const idemKey = `idem-${randomUUID()}`;
    const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
    const first = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}`, "idempotency-key": idemKey },
      payload,
    });
    expect(first.statusCode).toBe(201);
    const secretCode = (first.json() as { invite: { code: string } }).invite.code;
    const pool = getPool();
    await pool.query(`UPDATE device_credentials SET revoked_at = now() WHERE player_profile_id = $1::uuid`, [
      owner.player_profile_id,
    ]);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}`, "idempotency-key": idemKey },
      payload,
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.headers["idempotency-replayed"]).toBeUndefined();
    expect(JSON.stringify(replay.json())).not.toContain(secretCode);
  });

  it("does not replay invite retry via Idempotency-Key on a repeat request", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const res = await pool.query<{ id: string }>(
      `SELECT id::text FROM invites WHERE UPPER(code) = 'WOLVES26' LIMIT 1`,
    );
    const inviteId = res.rows[0]?.id;
    expect(inviteId).toBeTruthy();
    const idemKey = `idem-retry-${randomUUID()}`;
    const first = await app.inject({
      method: "POST",
      url: `/v1/invites/${inviteId}/retry`,
      headers: { "idempotency-key": idemKey },
    });
    expect(first.statusCode).toBe(200);
    const body1 = first.json() as { invite: { code: string } };
    const second = await app.inject({
      method: "POST",
      url: `/v1/invites/${inviteId}/retry`,
      headers: { "idempotency-key": idemKey },
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers["idempotency-replayed"]).toBeUndefined();
    expect((second.json() as { invite: { code: string } }).invite.code).toBe(body1.invite.code);
  });

  it("returns 429 on invite create when per-IP limit is exceeded", async () => {
    if (skip) {
      return;
    }
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_CREATE_RATE_LIMIT_MAX = "2";
    process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX = "100";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();
    try {
      resetInviteCreateDeviceRateLimitBucketsForTest();
      const claim = await teenClaim("Test Ip Rate");
      await joinWolvesCommunity(app, claim.device_token);
      const auth = { authorization: `Bearer ${claim.device_token}` };
      const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
      const ip = "203.0.113.50";
      for (let i = 0; i < 2; i++) {
        expect(
          (
            await limitedApp.inject({
              method: "POST",
              url: "/v1/invites",
              remoteAddress: ROUTER_ADDRESS,
              headers: { ...auth, "x-forwarded-for": ip },
              payload,
            })
          ).statusCode,
        ).toBe(201);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: "/v1/invites",
        remoteAddress: ROUTER_ADDRESS,
        headers: { ...auth, "x-forwarded-for": ip },
        payload,
      });
      expect(limited.statusCode).toBe(429);
    } finally {
      await limitedApp.close();
    }
  });

  it("returns 429 on invite create when per-device limit is exceeded", async () => {
    if (skip) {
      return;
    }
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_CREATE_RATE_LIMIT_MAX = "100";
    process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX = "2";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();
    try {
      resetInviteCreateDeviceRateLimitBucketsForTest();
      const claim = await teenClaim("Test Device Rate");
      await joinWolvesCommunity(app, claim.device_token);
      const auth = { authorization: `Bearer ${claim.device_token}` };
      const payload = { game_id: "game-team-wed", community_id: WOLVES_COMMUNITY_ID };
      const ipA = "203.0.113.51";
      const ipB = "203.0.113.52";
      for (const ip of [ipA, ipB]) {
        expect(
          (
            await limitedApp.inject({
              method: "POST",
              url: "/v1/invites",
              remoteAddress: ROUTER_ADDRESS,
              headers: { ...auth, "x-forwarded-for": ip },
              payload,
            })
          ).statusCode,
        ).toBe(201);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: "/v1/invites",
        remoteAddress: ROUTER_ADDRESS,
        headers: { ...auth, "x-forwarded-for": "203.0.113.53" },
        payload,
      });
      expect(limited.statusCode).toBe(429);
    } finally {
      await limitedApp.close();
    }
  });

  it("returns 429 when public invite resolve limit is exceeded", async () => {
    if (skip) {
      return;
    }
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX = "3";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();
    try {
      const ip = "203.0.113.60";
      for (let i = 0; i < 3; i++) {
        expect(
          (
            await limitedApp.inject({
              method: "GET",
              url: "/v1/invites/resolve/WOLVES26",
              remoteAddress: ROUTER_ADDRESS,
              headers: { "x-forwarded-for": ip },
            })
          ).statusCode,
        ).toBe(200);
      }
      const limited = await limitedApp.inject({
        method: "GET",
        url: "/v1/invites/resolve/WOLVES26",
        remoteAddress: ROUTER_ADDRESS,
        headers: { "x-forwarded-for": ip },
      });
      expect(limited.statusCode).toBe(429);
    } finally {
      await limitedApp.close();
    }
  });

  it("returns 429 when public invite retry limit is exceeded", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const res = await pool.query<{ id: string }>(
      `SELECT id::text FROM invites WHERE UPPER(code) = 'WOLVES26' LIMIT 1`,
    );
    const inviteId = res.rows[0]?.id;
    expect(inviteId).toBeTruthy();
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX = "3";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();
    try {
      const ip = "203.0.113.61";
      for (let i = 0; i < 3; i++) {
        expect(
          (
            await limitedApp.inject({
              method: "POST",
              url: `/v1/invites/${inviteId}/retry`,
              remoteAddress: ROUTER_ADDRESS,
              headers: { "x-forwarded-for": ip },
            })
          ).statusCode,
        ).toBe(200);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: `/v1/invites/${inviteId}/retry`,
        remoteAddress: ROUTER_ADDRESS,
        headers: { "x-forwarded-for": ip },
      });
      expect(limited.statusCode).toBe(429);
    } finally {
      await limitedApp.close();
    }
  });
});
