import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

describe("claim + device token auth (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
  });

  async function claimUnder13(
    displayName = "Test Wall Star 42",
    ageBand = "under13",
    deviceInstallId: string | undefined = randomUUID(),
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: displayName,
        age_band: ageBand,
        ...(deviceInstallId ? { device_install_id: deviceInstallId } : {}),
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
      account_state: string;
    };
  }

  it("POST /v1/onboarding/claim creates household, player, approval, and device token", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13();
    expect(claim.player_profile_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(claim.household_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(claim.device_token.startsWith("wst_")).toBe(true);
    expect(claim.parent_approval_request_id).toMatch(/^[0-9a-f-]{36}$/i);

    const pool = getPool();
    const hh = await pool.query(`SELECT id FROM households WHERE id = $1::uuid`, [claim.household_id]);
    expect(hh.rowCount).toBe(1);

    const cred = await pool.query(`SELECT token_hash FROM device_credentials WHERE player_profile_id = $1::uuid`, [
      claim.player_profile_id,
    ]);
    expect(cred.rowCount).toBe(1);
    expect(cred.rows[0]?.token_hash).not.toBe(claim.device_token);
  });

  it("treats unknown age_band values as under-13 (parent hold)", async () => {
    if (skip) {
      return;
    }
    for (const band of ["banana", "Under13", "under_13", undefined]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/onboarding/claim",
        payload: {
          display_name: `Test Age Band ${band ?? "missing"}`,
          ...(band !== undefined ? { age_band: band } : {}),
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json() as { account_state: string; parent_approval_request_id: string | null };
      expect(body.account_state).toBe("pending_parent_approval");
      expect(body.parent_approval_request_id).toMatch(/^[0-9a-f-]{36}$/i);
    }
  });

  it("rejects claim with expired invite code OLDCHALL", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Expired Invite",
        invite_code: "OLDCHALL",
      },
    });
    expect(res.statusCode).toBe(410);
    expect((res.json() as { code: string }).code).toBe("invite_expired");
  });

  it("rejects non-string age_band with 400 validation_error", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Non String Age",
        age_band: 12,
      },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("validation_error");
  });

  it("replays claim for same device_install_id without duplicate player (token rotation)", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Idempotent Claim",
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
    };

    const second = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Idempotent Claim Retry",
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json() as typeof firstBody;

    expect(secondBody.player_profile_id).toBe(firstBody.player_profile_id);
    expect(secondBody.household_id).toBe(firstBody.household_id);
    expect(secondBody.parent_approval_request_id).toBe(firstBody.parent_approval_request_id);
    expect(secondBody.device_token).not.toBe(firstBody.device_token);

    const pool = getPool();
    const players = await pool.query(
      `SELECT COUNT(*)::int AS c FROM player_profiles pp
       INNER JOIN device_install_claims dic ON dic.player_profile_id = pp.id
       WHERE dic.device_install_id = $1::uuid`,
      [installId],
    );
    expect(players.rows[0]?.c).toBe(1);

    const oldTokenSet = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${firstBody.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: firstBody.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(oldTokenSet.statusCode).toBe(401);

    const newTokenSet = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${secondBody.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: secondBody.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(newTokenSet.statusCode).toBe(201);
  });

  it("concurrent claims for same device_install_id create one player", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const payload = {
      display_name: "Test Concurrent Claim",
      age_band: "teen",
      device_install_id: installId,
    };
    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/v1/onboarding/claim", payload }),
      app.inject({ method: "POST", url: "/v1/onboarding/claim", payload }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    const bodyA = a.json() as { player_profile_id: string; household_id: string };
    const bodyB = b.json() as { player_profile_id: string; household_id: string };
    expect(bodyA.player_profile_id).toBe(bodyB.player_profile_id);
    expect(bodyA.household_id).toBe(bodyB.household_id);

    const pool = getPool();
    const count = await pool.query(
      `SELECT COUNT(*)::int AS c FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    expect(count.rows[0]?.c).toBe(1);
  });

  it("returns 401 for parent bearer with malformed UUID after parent: prefix", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Bad Parent UUID");
    const res = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
      headers: { authorization: "Bearer parent:00000000-0000-0000-0000-000000000000" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("stub parent approve returns 501 when NODE_ENV is not development or test", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Parent Stub Gate");
    const parentId = randomUUID();
    const pool = getPool();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, claim.household_id],
    );

    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "staging";
    try {
      const res = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { authorization: `Bearer parent:${parentId}` },
      });
      expect(res.statusCode).toBe(501);
      expect((res.json() as { code: string }).code).toBe("not_implemented");
    } finally {
      if (prev === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prev;
      }
    }
  });

  it("POST /v1/onboarding/claim rejects non-object body with 400", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: null,
    });
    expect(res.statusCode).toBe(400);
  });

  it("GET /v1/bootstrap works without Authorization", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { catalog: Record<string, unknown> };
    expect(body.catalog).toBeDefined();
  });

  it("POST /v1/sets rejects missing or invalid device token with 401", async () => {
    if (skip) {
      return;
    }
    const clientSetId = randomUUID();
    const noAuth = await app.inject({
      method: "POST",
      url: "/v1/sets",
      payload: {
        client_set_id: clientSetId,
        client_player_id: randomUUID(),
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(noAuth.statusCode).toBe(401);

    const badToken = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: "Bearer wst_not_a_real_token_aaaaaaaaaaaaaaaa" },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: randomUUID(),
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(badToken.statusCode).toBe(401);

    const claim = await claimUnder13("Test Revoked Token");
    const pool = getPool();
    await pool.query(`UPDATE device_credentials SET revoked_at = now() WHERE player_profile_id = $1::uuid`, [
      claim.player_profile_id,
    ]);
    const revoked = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claim.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(revoked.statusCode).toBe(401);
  });

  it("POST /v1/sets rejects bad client_player_id and foreign player id", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Player UUID Gate");

    const nonUuid = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: "not-a-uuid",
        game_id: "game-team-wed",
        total_reps: 2,
      },
    });
    expect(nonUuid.statusCode).toBe(400);

    const wrongPlayer = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        game_id: "game-team-wed",
        total_reps: 2,
      },
    });
    expect(wrongPlayer.statusCode).toBe(403);
  });

  it("accepts uppercase client_player_id matching token player", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Uppercase Player Id");
    const upper = claim.player_profile_id.toUpperCase();
    const res = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: upper,
        game_id: "game-team-wed",
        total_reps: 3,
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it("idempotent replay of another player client_set_id returns 409", async () => {
    if (skip) {
      return;
    }
    const claimA = await claimUnder13("Test Player A Replay", "teen");
    const claimB = await claimUnder13("Test Player B Replay", "teen");
    const sharedSetId = randomUUID();
    const first = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimA.device_token}` },
      payload: {
        client_set_id: sharedSetId,
        client_player_id: claimA.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 5,
      },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimB.device_token}` },
      payload: {
        client_set_id: sharedSetId,
        client_player_id: claimB.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 5,
      },
    });
    expect(second.statusCode).toBe(409);
  });

  it("child cannot self-approve via household_id parent bearer or device token", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Self Approve Block");
    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: claim.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 4,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("held_for_parent");

    const asHousehold = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${claim.household_id}` },
    });
    expect(asHousehold.statusCode).toBe(401);

    const asDevice = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${claim.device_token}` },
    });
    expect(asDevice.statusCode).toBe(403);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: claim.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 4,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { status: string }).status).toBe("held_for_parent");
  });

  it("malformed approval requestId returns 400", async () => {
    if (skip) {
      return;
    }
    const parentId = randomUUID();
    const claim = await claimUnder13("Test Malformed Approve Id");
    const pool = getPool();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, claim.household_id],
    );
    const res = await app.inject({
      method: "POST",
      url: "/v1/parent/approvals/not-a-uuid/approve",
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it("claim → set held_for_parent → parent approve → set posted", async () => {
    if (skip) {
      return;
    }
    const claim = await claimUnder13("Test Player E2E Flow");
    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: claim.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 9,
        duration_seconds: 30,
      },
    });
    expect(setRes.statusCode).toBe(201);
    const setBody = setRes.json() as { status: string; idempotent: boolean };
    expect(setBody.status).toBe("held_for_parent");
    expect(setBody.idempotent).toBe(false);

    const parentId = randomUUID();
    const pool = getPool();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, claim.household_id],
    );

    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claim.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: claim.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 9,
      },
    });
    expect(replay.statusCode).toBe(200);
    const replayBody = replay.json() as { status: string; idempotent: boolean };
    expect(replayBody.status).toBe("posted");
    expect(replayBody.idempotent).toBe(true);
  });
});