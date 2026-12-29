import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

function testClaimSecret(): string {
  return randomBytes(32).toString("base64url");
}

function expectAlreadyClaimedBody(body: Record<string, unknown>): void {
  expect(body.code).toBe("already_claimed");
  expect(typeof body.message).toBe("string");
  expect(body).not.toHaveProperty("device_token");
  expect(body).not.toHaveProperty("player_profile_id");
  expect(body).not.toHaveProperty("household_id");
}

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

  it("rejects non-string display_name, device_install_id, and invite_code with 400", async () => {
    if (skip) {
      return;
    }
    const cases = [
      { field: "display_name", payload: { display_name: 42, age_band: "teen" } },
      { field: "device_install_id", payload: { display_name: "Test", device_install_id: 1, age_band: "teen" } },
      { field: "invite_code", payload: { display_name: "Test", invite_code: 99, age_band: "teen" } },
    ];
    for (const { field, payload } of cases) {
      const res = await app.inject({ method: "POST", url: "/v1/onboarding/claim", payload });
      expect(res.statusCode, field).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });

  it("stolen device_install_id without proof returns 409 and leaves the original token working", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Kid Original",
        age_band: "under13",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(first.statusCode).toBe(201);
    const kid = first.json() as { player_profile_id: string; device_token: string };

    const attacker = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Attacker Name",
        age_band: "teen",
        device_install_id: installId,
        invite_code: "WOLVES26",
      },
    });
    expect(attacker.statusCode).toBe(409);
    expectAlreadyClaimedBody(attacker.json());
    expect(attacker.json()).not.toHaveProperty("device_token");

    const kidSet = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(kidSet.statusCode).toBe(201);
  });

  it("replays with Bearer proof: same ids, rotated token, prior token revoked", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Bearer Replay",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { player_profile_id: string; household_id: string; device_token: string };

    const second = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${firstBody.device_token}` },
      payload: {
        display_name: "Ignored",
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json() as typeof firstBody;
    expect(secondBody.player_profile_id).toBe(firstBody.player_profile_id);
    expect(secondBody.household_id).toBe(firstBody.household_id);
    expect(secondBody.device_token).not.toBe(firstBody.device_token);

    const oldAuth = await app.inject({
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
    expect(oldAuth.statusCode).toBe(401);

    const newAuth = await app.inject({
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
    expect(newAuth.statusCode).toBe(201);
  });

  it("replays with claim_secret proof (no Bearer)", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Secret Replay",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { player_profile_id: string; device_token: string };

    const second = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Secret Replay Retry",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json() as typeof firstBody;
    expect(secondBody.player_profile_id).toBe(firstBody.player_profile_id);
    expect(secondBody.device_token).not.toBe(firstBody.device_token);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${secondBody.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: secondBody.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 2,
      },
    });
    expect(setRes.statusCode).toBe(201);
  });

  it("lost-response retry with claim_secret only returns same player and a working token", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Lost Response",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { player_profile_id: string };

    const retry = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Lost Response",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(retry.statusCode).toBe(200);
    const retryBody = retry.json() as { player_profile_id: string; device_token: string };
    expect(retryBody.player_profile_id).toBe(firstBody.player_profile_id);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${retryBody.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: retryBody.player_profile_id,
        game_id: "game-team-wed",
        total_reps: 1,
      },
    });
    expect(setRes.statusCode).toBe(201);
  });

  it("wrong claim_secret returns 409 without revoking the active token", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Wrong Secret",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { player_profile_id: string; device_token: string };

    const bad = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Wrong Secret",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: testClaimSecret(),
      },
    });
    expect(bad.statusCode).toBe(409);
    expectAlreadyClaimedBody(bad.json());

    const stillGood = await app.inject({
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
    expect(stillGood.statusCode).toBe(201);
  });

  it("replay with another install valid Bearer returns 409", async () => {
    if (skip) {
      return;
    }
    const installA = randomUUID();
    const installB = randomUUID();
    const secretA = testClaimSecret();
    const secretB = testClaimSecret();
    await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Player A",
        age_band: "teen",
        device_install_id: installA,
        claim_secret: secretA,
      },
    });
    const claimB = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Player B",
        age_band: "teen",
        device_install_id: installB,
        claim_secret: secretB,
      },
    });
    const bodyB = claimB.json() as { device_token: string };

    const cross = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${bodyB.device_token}` },
      payload: {
        display_name: "Test Cross",
        age_band: "teen",
        device_install_id: installA,
      },
    });
    expect(cross.statusCode).toBe(409);
    expectAlreadyClaimedBody(cross.json());
  });

  it("replay after parent approval reports account_state approved", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Approved Replay",
        age_band: "under13",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as {
      player_profile_id: string;
      household_id: string;
      parent_approval_request_id: string;
      device_token: string;
    };

    const parentId = randomUUID();
    const pool = getPool();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, claimed.household_id],
    );
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claimed.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Approved Replay",
        age_band: "under13",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(replay.statusCode).toBe(200);
    const replayBody = replay.json() as { account_state: string; parent_approval_request_id: string | null };
    expect(replayBody.account_state).toBe("approved");
    expect(replayBody.parent_approval_request_id).toBeNull();
  });

  it("concurrent first claims with shared claim_secret yield exactly one 201 (others 200 or 409, never 503)", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const payload = {
      display_name: "Test Concurrent Claim",
      age_band: "teen",
      device_install_id: installId,
      claim_secret: secret,
    };
    const [a, b, c] = await Promise.all([
      app.inject({ method: "POST", url: "/v1/onboarding/claim", payload }),
      app.inject({ method: "POST", url: "/v1/onboarding/claim", payload }),
      app.inject({ method: "POST", url: "/v1/onboarding/claim", payload }),
    ]);
    const codes = [a.statusCode, b.statusCode, c.statusCode];
    expect(codes.filter((code) => code === 201)).toHaveLength(1);
    expect(codes.every((code) => code === 200 || code === 201 || code === 409)).toBe(true);
    expect(codes.some((code) => code === 503)).toBe(false);

    const successes = [a, b, c].filter((r) => r.statusCode === 200 || r.statusCode === 201);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    const firstBody = successes[0]!.json() as { player_profile_id: string; household_id: string };
    for (const res of successes) {
      const body = res.json() as { player_profile_id: string; household_id: string };
      expect(body.player_profile_id).toBe(firstBody.player_profile_id);
      expect(body.household_id).toBe(firstBody.household_id);
    }

    const pool = getPool();
    const count = await pool.query(
      `SELECT COUNT(*)::int AS c FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    expect(count.rows[0]?.c).toBe(1);
  });

  it("Bearer replay backfills claim_secret_hash when first claim omitted claim_secret", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Backfill Secret",
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(first.statusCode).toBe(201);
    const kid = first.json() as { device_token: string; player_profile_id: string };

    const pool = getPool();
    const beforeHash = await pool.query<{ claim_secret_hash: string | null }>(
      `SELECT claim_secret_hash FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    expect(beforeHash.rows[0]?.claim_secret_hash).toBeNull();

    const backfill = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        display_name: "Test Backfill Secret",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(backfill.statusCode).toBe(200);

    const afterHash = await pool.query<{ claim_secret_hash: string | null }>(
      `SELECT claim_secret_hash FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    expect(afterHash.rows[0]?.claim_secret_hash).not.toBeNull();

    const secretReplay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Backfill Secret",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(secretReplay.statusCode).toBe(200);
    expect((secretReplay.json() as { player_profile_id: string }).player_profile_id).toBe(kid.player_profile_id);
  });

  it("does not overwrite existing claim_secret_hash on Bearer replay with a new claim_secret", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const originalSecret = testClaimSecret();
    const replacementSecret = testClaimSecret();
    const first = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test No Overwrite",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: originalSecret,
      },
    });
    expect(first.statusCode).toBe(201);
    const kid = first.json() as { device_token: string };

    const pool = getPool();
    const stored = await pool.query<{ claim_secret_hash: string | null }>(
      `SELECT claim_secret_hash FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    const originalHash = stored.rows[0]?.claim_secret_hash;

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        display_name: "Test No Overwrite",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: replacementSecret,
      },
    });
    expect(replay.statusCode).toBe(200);

    const after = await pool.query<{ claim_secret_hash: string | null }>(
      `SELECT claim_secret_hash FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [installId],
    );
    expect(after.rows[0]?.claim_secret_hash).toBe(originalHash);

    const wrongSecret = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test No Overwrite",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: replacementSecret,
      },
    });
    expect(wrongSecret.statusCode).toBe(409);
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