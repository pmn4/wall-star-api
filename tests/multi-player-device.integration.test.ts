import { createHash, randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { mintDeviceToken } from "../src/auth/deviceToken.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";

const SEED_GAME = "game-team-wed";
const THEO_NAME = "Theo";
const MIA_NAME = "Mia";
const VICTIM_SECRET_NAME = "VictimSecretClaimName";

function expectAlreadyClaimedBody(body: Record<string, unknown>): void {
  expect(body.code).toBe("already_claimed");
  expect(typeof body.message).toBe("string");
  expect(body).not.toHaveProperty("device_token");
  expect(body).not.toHaveProperty("player_profile_id");
  expect(body).not.toHaveProperty("household_id");
  expect(body).not.toHaveProperty("display_name");
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

describe("multi-player device household routes (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  afterAll(async () => {
    await app.close();
  });

  async function claimOnInstall(
    displayName: string,
    ageBand: string,
    installId: string,
    claimSecret?: string,
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: displayName,
        age_band: ageBand,
        device_install_id: installId,
        ...(claimSecret ? { claim_secret: claimSecret } : {}),
      },
    });
    return res;
  }

  async function postSet(token: string, playerId: string, reps: number) {
    return app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: playerId,
        game_id: SEED_GAME,
        total_reps: reps,
        duration_seconds: 30,
      },
    });
  }

  it("two kids on one install get distinct tokens and correct set attribution", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const theo = await claimOnInstall(THEO_NAME, "teen", installId);
    expect(theo.statusCode).toBe(201);
    const theoBody = theo.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };

    const miaCreate = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${theoBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(miaCreate.statusCode).toBe(201);
    const miaBody = miaCreate.json() as {
      player_profile_id: string;
      device_token: string;
      status: string;
    };
    expect(miaBody.device_token).not.toBe(theoBody.device_token);
    expect(miaBody.status).toBe("active");

    const theoSet = await postSet(theoBody.device_token, theoBody.player_profile_id, 11);
    const miaSet = await postSet(miaBody.device_token, miaBody.player_profile_id, 22);
    expect(theoSet.statusCode).toBe(201);
    expect(miaSet.statusCode).toBe(201);

    const rows = await pool.query<{ player_profile_id: string; rep_count: number }>(
      `SELECT gs.player_profile_id::text, sr.rep_count
       FROM set_records sr
       JOIN game_sessions gs ON gs.id = sr.game_session_id
       WHERE gs.player_profile_id = ANY($1::uuid[])
       ORDER BY sr.rep_count`,
      [[theoBody.player_profile_id, miaBody.player_profile_id]],
    );
    expect(rows.rowCount).toBe(2);
    expect(rows.rows.map((r) => r.rep_count).sort()).toEqual([11, 22]);
  });

  it("sibling adds 13+ kid as active without approval request", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const host = await claimOnInstall(THEO_NAME, "teen", installId);
    const hostBody = host.json() as { device_token: string; household_id: string };

    const res = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${hostBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { status: string; approval_request_id?: string };
    expect(body.status).toBe("active");
    expect(body.approval_request_id).toBeUndefined();
  });

  it("sibling adds under-13 kid as pending with held sets and approval request", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const host = await claimOnInstall(THEO_NAME, "teen", installId);
    const hostBody = host.json() as { device_token: string };

    const res = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${hostBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      status: string;
      approval_request_id: string;
      player_profile_id: string;
      device_token: string;
    };
    expect(body.status).toBe("pending_parent_approval");
    expect(body.approval_request_id).toBeDefined();

    const approvalCount = await pool.query(
      `SELECT COUNT(*)::int AS c FROM parent_approval_requests
       WHERE id = $1::uuid AND request_type = 'onboarding_claim' AND status = 'pending'`,
      [body.approval_request_id],
    );
    expect(approvalCount.rows[0]?.c).toBe(1);

    const setRes = await postSet(body.device_token, body.player_profile_id, 7);
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { publish_status: string }).publish_status).toBe("held_for_parent");
  });

  it("parent adds under-13 kid with pre-approved onboarding_claim; set publishes when consent passes", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const teen = await claimOnInstall(THEO_NAME, "teen", installId);
    const householdId = (teen.json() as { household_id: string }).household_id;
    const { parentToken, parentAccountId } = await insertParentWithWspToken(pool, householdId, {
      coppaVerified: true,
    });

    const res = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      status: string;
      player_profile_id: string;
      device_token: string;
      approval_request_id?: string;
    };
    expect(body.status).toBe("active");
    expect(body.approval_request_id).toBeUndefined();

    const req = await pool.query<{
      status: string;
      resolved_at: Date | null;
      payload: { decided_by_parent_account_id?: string };
    }>(
      `SELECT status::text, resolved_at, payload
       FROM parent_approval_requests
       WHERE player_profile_id = $1::uuid AND request_type = 'onboarding_claim'
       ORDER BY created_at DESC LIMIT 1`,
      [body.player_profile_id],
    );
    expect(req.rowCount).toBe(1);
    expect(req.rows[0]?.status).toBe("approved");
    expect(req.rows[0]?.resolved_at).not.toBeNull();
    expect(req.rows[0]?.payload.decided_by_parent_account_id).toBe(parentAccountId);

    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true, feed_visible_to_friends = false
       WHERE household_id = $1::uuid`,
      [householdId],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard, show_display_name_publicly)
       VALUES ($1::uuid, true, false)
       ON CONFLICT (player_profile_id)
       DO UPDATE SET show_on_leaderboard = true, show_display_name_publicly = false`,
      [body.player_profile_id],
    );

    const setRes = await postSet(body.device_token, body.player_profile_id, 19);
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { publish_status: string }).publish_status).toBe("posted");

    const pub = await pool.query<{ published_to_leaderboard: boolean }>(
      `SELECT sr.published_to_leaderboard FROM set_records sr
       JOIN game_sessions gs ON gs.id = sr.game_session_id
       WHERE gs.player_profile_id = $1::uuid`,
      [body.player_profile_id],
    );
    expect(pub.rows[0]?.published_to_leaderboard).toBe(true);
  });

  it("GET /v1/parent/approvals lists sibling under-13 pending and parent-created under-13 approved", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const teen = await claimOnInstall(THEO_NAME, "teen", installId);
    const teenBody = teen.json() as { device_token: string; household_id: string };
    const { parentToken } = await insertParentWithWspToken(pool, teenBody.household_id);

    const siblingKid = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${teenBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(siblingKid.statusCode).toBe(201);
    const siblingBody = siblingKid.json() as { player_profile_id: string; approval_request_id: string };

    const parentKid = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: {
        display_name: "Kid Parent Added",
        age_band: "under13",
        device_install_id: installId,
      },
    });
    expect(parentKid.statusCode).toBe(201);
    const parentBody = parentKid.json() as { player_profile_id: string };

    const pending = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals?status=pending",
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(pending.statusCode).toBe(200);
    const pendingRows = (pending.json() as {
      approvals: { player_profile_id: string; status: string; request_type: string }[];
    }).approvals;
    const siblingPending = pendingRows.find((r) => r.player_profile_id === siblingBody.player_profile_id);
    expect(siblingPending?.status).toBe("pending");
    expect(siblingPending?.request_type).toBe("onboarding_claim");
    expect(pendingRows.some((r) => r.player_profile_id === parentBody.player_profile_id)).toBe(false);

    const approved = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals?status=approved",
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(approved.statusCode).toBe(200);
    const approvedRows = (approved.json() as {
      approvals: { player_profile_id: string; status: string; request_type: string }[];
    }).approvals;
    const parentApproved = approvedRows.find((r) => r.player_profile_id === parentBody.player_profile_id);
    expect(parentApproved?.status).toBe("approved");
    expect(parentApproved?.request_type).toBe("onboarding_claim");
    expect(approvedRows.some((r) => r.player_profile_id === siblingBody.player_profile_id)).toBe(false);
  });

  it("profile picker lists household players with aliases only", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const theo = await claimOnInstall(THEO_NAME, "teen", installId);
    const theoBody = theo.json() as { device_token: string };

    await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${theoBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: installId,
      },
    });

    const list = await app.inject({
      method: "GET",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${theoBody.device_token}` },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { players: { alias: string; status: string }[] };
    expect(body.players.length).toBeGreaterThanOrEqual(2);
    expect(body.players.every((p) => p.alias.length > 0)).toBe(true);
    expectNoPrivateIdentityFields(body, THEO_NAME, { householdPicker: true });
    expectNoPrivateIdentityFields(body, MIA_NAME, { householdPicker: true });
  });

  it("token re-mint revokes only the targeted player credential on the install", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const theo = await claimOnInstall(THEO_NAME, "teen", installId);
    const theoBody = theo.json() as { player_profile_id: string; device_token: string };
    const oldTheoHash = tokenHash(theoBody.device_token);

    const miaRes = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${theoBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: installId,
      },
    });
    const miaBody = miaRes.json() as { player_profile_id: string; device_token: string };
    const miaHash = tokenHash(miaBody.device_token);

    const mint = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${theoBody.player_profile_id}/token`,
      headers: { authorization: `Bearer ${theoBody.device_token}` },
      payload: { device_install_id: installId },
    });
    expect(mint.statusCode).toBe(201);
    const newTheoToken = (mint.json() as { device_token: string }).device_token;
    expect(newTheoToken).not.toBe(theoBody.device_token);

    const creds = await pool.query<{ token_hash: string; revoked_at: Date | null }>(
      `SELECT token_hash, revoked_at FROM device_credentials
       WHERE device_install_id = $1::uuid AND token_hash = ANY($2::text[])`,
      [installId, [oldTheoHash, miaHash, tokenHash(newTheoToken)]],
    );
    const byHash = new Map(creds.rows.map((r) => [r.token_hash, r.revoked_at]));
    expect(byHash.get(oldTheoHash)).not.toBeNull();
    expect(byHash.get(miaHash)).toBeNull();
    expect(byHash.get(tokenHash(newTheoToken))).toBeNull();
  });

  it("cross-household player token mint returns 404", async () => {
    if (skip) {
      return;
    }
    const installA = randomUUID();
    const installB = randomUUID();
    const a = await claimOnInstall(THEO_NAME, "teen", installA);
    const b = await claimOnInstall(MIA_NAME, "teen", installB);
    const aBody = a.json() as { device_token: string };
    const bBody = b.json() as { player_profile_id: string };

    const res = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${bBody.player_profile_id}/token`,
      headers: { authorization: `Bearer ${aBody.device_token}` },
      payload: { device_install_id: installA },
    });
    expect(res.statusCode).toBe(404);
  });

  it("device install mismatch on token mint returns 403", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const otherInstall = randomUUID();
    const teen = await claimOnInstall(THEO_NAME, "teen", installId);
    const body = teen.json() as { player_profile_id: string; device_token: string };

    const res = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${body.player_profile_id}/token`,
      headers: { authorization: `Bearer ${body.device_token}` },
      payload: { device_install_id: otherInstall },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects parent wsp_ token mint when install is not in the parent household", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    const victim = await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);
    const victimBody = victim.json() as { device_token: string; player_profile_id: string };

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerBody = attacker.json() as {
      device_token: string;
      player_profile_id: string;
      household_id: string;
    };
    const { parentToken } = await insertParentWithWspToken(pool, attackerBody.household_id);

    const blocked = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${attackerBody.player_profile_id}/token`,
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { device_install_id: victimInstall },
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string }).code).toBe("forbidden");

    const victimSet = await postSet(victimBody.device_token, victimBody.player_profile_id, 3);
    expect(victimSet.statusCode).toBe(201);
  });

  it("rejects token mint when device_install_id was never claimed", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const teen = await claimOnInstall(THEO_NAME, "teen", installId);
    const body = teen.json() as { player_profile_id: string; device_token: string };
    const neverClaimedInstall = randomUUID();

    const res = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${body.player_profile_id}/token`,
      headers: { authorization: `Bearer ${body.device_token}` },
      payload: { device_install_id: neverClaimedInstall },
    });
    expect(res.statusCode).toBe(403);
  });

  it("returns 409 household_player_limit when cap exceeded", async () => {
    if (skip) {
      return;
    }
    const prevLimit = process.env.HOUSEHOLD_PLAYER_LIMIT_MAX;
    process.env.HOUSEHOLD_PLAYER_LIMIT_MAX = "2";
    try {
      const installId = randomUUID();
      const host = await claimOnInstall(THEO_NAME, "teen", installId);
      const hostBody = host.json() as { device_token: string };

      const second = await app.inject({
        method: "POST",
        url: "/v1/households/me/players",
        headers: { authorization: `Bearer ${hostBody.device_token}` },
        payload: {
          display_name: MIA_NAME,
          age_band: "teen",
          device_install_id: installId,
        },
      });
      expect(second.statusCode).toBe(201);

      const third = await app.inject({
        method: "POST",
        url: "/v1/households/me/players",
        headers: { authorization: `Bearer ${hostBody.device_token}` },
        payload: {
          display_name: "Kid Three",
          age_band: "teen",
          device_install_id: installId,
        },
      });
      expect(third.statusCode).toBe(409);
      expect((third.json() as { code: string }).code).toBe("household_player_limit");
    } finally {
      if (prevLimit === undefined) {
        delete process.env.HOUSEHOLD_PLAYER_LIMIT_MAX;
      } else {
        process.env.HOUSEHOLD_PLAYER_LIMIT_MAX = prevLimit;
      }
    }
  });

  it("claim replay accepts bearer token from the same household on the install", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const first = await claimOnInstall(THEO_NAME, "teen", installId);
    const firstBody = first.json() as { player_profile_id: string; device_token: string };

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${firstBody.device_token}` },
      payload: {
        display_name: "Ignored",
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { player_profile_id: string }).player_profile_id).toBe(
      firstBody.player_profile_id,
    );
  });

  it("claim replay still returns the original claimed player", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const secret = "x".repeat(32);
    const first = await claimOnInstall(THEO_NAME, "teen", installId, secret);
    const firstBody = first.json() as { player_profile_id: string; device_token: string };

    await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${firstBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: installId,
      },
    });

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Ignored",
        age_band: "teen",
        device_install_id: installId,
        claim_secret: secret,
      },
    });
    expect(replay.statusCode).toBe(200);
    const replayBody = replay.json() as { player_profile_id: string };
    expect(replayBody.player_profile_id).toBe(firstBody.player_profile_id);
  });

  it("rejects wst_ add-player when device_install_id belongs to another household", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    const victim = await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);
    const victimBody = victim.json() as {
      device_token: string;
      player_profile_id: string;
      household_id: string;
    };

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerBody = attacker.json() as { device_token: string; household_id: string };

    const blocked = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${attackerBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string }).code).toBe("forbidden");

    const planted = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM device_credentials
       WHERE device_install_id = $1::uuid AND household_id = $2::uuid`,
      [victimInstall, attackerBody.household_id],
    );
    expect(Number(planted.rows[0]?.count ?? "0")).toBe(0);

    const victimSet = await postSet(victimBody.device_token, victimBody.player_profile_id, 5);
    expect(victimSet.statusCode).toBe(201);
  });

  it("rejects parent wsp_ add-player when install is not in the parent household", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerHousehold = (attacker.json() as { household_id: string }).household_id;
    const { parentToken } = await insertParentWithWspToken(pool, attackerHousehold);

    const blocked = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(blocked.statusCode).toBe(403);
  });

  it("blocks cross-household add-player plus claim replay attack without leaking victim identity", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    const victim = await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);
    const victimBody = victim.json() as { device_token: string; player_profile_id: string };

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerBody = attacker.json() as { device_token: string };

    const add = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${attackerBody.device_token}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(add.statusCode).toBe(403);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${attackerBody.device_token}` },
      payload: {
        display_name: "AttackerReplay",
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(replay.statusCode).toBe(409);
    expectAlreadyClaimedBody(replay.json() as Record<string, unknown>);
    expect(JSON.stringify(replay.json())).not.toContain(VICTIM_SECRET_NAME);

    const victimSet = await postSet(victimBody.device_token, victimBody.player_profile_id, 9);
    expect(victimSet.statusCode).toBe(201);
  });

  it("claim replay rejects foreign-household planted credential without leaking victim identity", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    const victim = await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);
    const victimBody = victim.json() as {
      device_token: string;
      player_profile_id: string;
      household_id: string;
    };

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerBody = attacker.json() as {
      device_token: string;
      player_profile_id: string;
      household_id: string;
    };

    const planted = mintDeviceToken();
    await pool.query(
      `INSERT INTO device_credentials (household_id, player_profile_id, token_hash, device_install_id)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
      [attackerBody.household_id, attackerBody.player_profile_id, planted.tokenHash, victimInstall],
    );

    const replay = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { authorization: `Bearer ${planted.token}` },
      payload: {
        display_name: "AttackerReplay",
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(replay.statusCode).toBe(409);
    const replayBody = replay.json() as Record<string, unknown>;
    expectAlreadyClaimedBody(replayBody);
    const replayJson = JSON.stringify(replayBody);
    expect(replayJson).not.toContain(VICTIM_SECRET_NAME);
    expect(replayJson).not.toContain(victimBody.household_id);

    const victimSet = await postSet(victimBody.device_token, victimBody.player_profile_id, 12);
    expect(victimSet.statusCode).toBe(201);
  });

  it("claim row household wins over foreign planted credential for parent add-player and mint", async () => {
    if (skip) {
      return;
    }
    const victimInstall = randomUUID();
    const victim = await claimOnInstall(VICTIM_SECRET_NAME, "teen", victimInstall);
    const victimBody = victim.json() as {
      device_token: string;
      player_profile_id: string;
      household_id: string;
    };

    const attackerInstall = randomUUID();
    const attacker = await claimOnInstall(THEO_NAME, "teen", attackerInstall);
    const attackerBody = attacker.json() as {
      player_profile_id: string;
      household_id: string;
    };

    const planted = mintDeviceToken();
    await pool.query(
      `INSERT INTO device_credentials (household_id, player_profile_id, token_hash, device_install_id)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
      [attackerBody.household_id, attackerBody.player_profile_id, planted.tokenHash, victimInstall],
    );

    const { parentToken: attackerParent } = await insertParentWithWspToken(pool, attackerBody.household_id);
    const addBlocked = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${attackerParent}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: victimInstall,
      },
    });
    expect(addBlocked.statusCode).toBe(403);
    expect((addBlocked.json() as { code: string }).code).toBe("forbidden");

    const mintBlocked = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${attackerBody.player_profile_id}/token`,
      headers: { authorization: `Bearer ${attackerParent}` },
      payload: { device_install_id: victimInstall },
    });
    expect(mintBlocked.statusCode).toBe(403);

    const { parentToken: victimParent } = await insertParentWithWspToken(pool, victimBody.household_id);
    const victimMint = await app.inject({
      method: "POST",
      url: `/v1/households/me/players/${victimBody.player_profile_id}/token`,
      headers: { authorization: `Bearer ${victimParent}` },
      payload: { device_install_id: victimInstall },
    });
    expect(victimMint.statusCode).toBe(201);
    const victimMintToken = (victimMint.json() as { device_token: string }).device_token;
    expect(typeof victimMintToken).toBe("string");

    const victimSet = await postSet(victimMintToken, victimBody.player_profile_id, 7);
    expect(victimSet.statusCode).toBe(201);
  });

  it("parent add-player allowed when install has credential only and no claim row", async () => {
    if (skip) {
      return;
    }
    const hostInstall = randomUUID();
    const host = await claimOnInstall(THEO_NAME, "teen", hostInstall);
    const hostBody = host.json() as { household_id: string; player_profile_id: string };

    const credentialOnlyInstall = randomUUID();
    const orphanCred = mintDeviceToken();
    await pool.query(
      `INSERT INTO device_credentials (household_id, player_profile_id, token_hash, device_install_id)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
      [hostBody.household_id, hostBody.player_profile_id, orphanCred.tokenHash, credentialOnlyInstall],
    );

    const claimCount = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM device_install_claims WHERE device_install_id = $1::uuid`,
      [credentialOnlyInstall],
    );
    expect(Number(claimCount.rows[0]?.count ?? "0")).toBe(0);

    const { parentToken } = await insertParentWithWspToken(pool, hostBody.household_id);
    const add = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: {
        display_name: MIA_NAME,
        age_band: "teen",
        device_install_id: credentialOnlyInstall,
      },
    });
    expect(add.statusCode).toBe(201);
    expect(typeof (add.json() as { device_token: string }).device_token).toBe("string");
  });

  it("cross-household list does not leak other household players", async () => {
    if (skip) {
      return;
    }
    const installA = randomUUID();
    const installB = randomUUID();
    const a = await claimOnInstall(THEO_NAME, "teen", installA);
    await claimOnInstall(MIA_NAME, "teen", installB);
    const aBody = a.json() as { device_token: string };

    const list = await app.inject({
      method: "GET",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${aBody.device_token}` },
    });
    expect(list.statusCode).toBe(200);
    const players = (list.json() as { players: { player_profile_id: string }[] }).players;
    expect(players).toHaveLength(1);
  });
});
