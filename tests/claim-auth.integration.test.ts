import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { checkDatabase, getPool } from "../src/db.js";

const dbReady = async (): Promise<boolean> => {
  try {
    return await checkDatabase();
  } catch {
    return false;
  }
};

const FAKE_DEVICE_ID = "c1111111-1111-4111-8111-111111111111";

describe("claim + device token auth (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await dbReady());
  });

  afterAll(async () => {
    await app.close();
  });

  async function claimUnder13(displayName = "Test Wall Star 42") {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: displayName,
        age_band: "under13",
        device_install_id: FAKE_DEVICE_ID,
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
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