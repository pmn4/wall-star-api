import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { getPool } from "../src/db.js";
import { insertParentAccountFixture, insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

describe("parent approvals in production semantics (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;
  let prevNodeEnv: string | undefined;

  beforeAll(async () => {
    prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  afterEach(() => {
    process.env.NODE_ENV = "production";
  });

  afterAll(async () => {
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
    await app.close();
  });

  async function claimUnder13(name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: name, age_band: "under13" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
    };
  }

  async function claimTeen(name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: name, age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string; household_id: string };
  }

  async function claimKid(name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: name, age_band: "kid", device_install_id: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string | null;
    };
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

  async function verifyHouseholdConsent(householdId: string) {
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now()
       WHERE household_id = $1::uuid`,
      [householdId, ConsentMethod.emailPlus],
    );
  }

  it("onboarding approve without VPC returns 403 parent_consent_required and leaves request pending", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    await postSet(kid.device_token, kid.player_profile_id, 22);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: false });
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string; message: string }).code).toBe("parent_consent_required");

    const list = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals?status=pending",
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(list.statusCode).toBe(200);
    const pendingIds = (list.json() as { approvals: { approval_request_id: string }[] }).approvals.map(
      (a) => a.approval_request_id,
    );
    expect(pendingIds).toContain(kid.parent_approval_request_id);

    const pub = await pool.query<{ published_to_leaderboard: boolean }>(
      `SELECT sr.published_to_leaderboard FROM set_records sr
       JOIN game_sessions gs ON gs.id = sr.game_session_id
       WHERE gs.player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(pub.rows[0]?.published_to_leaderboard).toBe(false);
  });

  it("onboarding approve succeeds after VPC and publish; second approve is 409", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    await postSet(kid.device_token, kid.player_profile_id, 33);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: false });
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(blocked.statusCode).toBe(403);

    await verifyHouseholdConsent(kid.household_id);
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { sets_published: boolean }).sets_published).toBe(true);

    const replay = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(replay.statusCode).toBe(409);
  });

  it("approve onboarding_claim publishes held sets when NODE_ENV is production", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    await postSet(kid.device_token, kid.player_profile_id, 40);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, {
      coppaVerified: true,
    });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { sets_published: boolean }).sets_published).toBe(true);
  });

  it("deny onboarding_claim returns denied and blocks republish without side effects", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const deny = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/deny`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(deny.statusCode).toBe(200);
    expect(deny.json()).toEqual({
      id: kid.parent_approval_request_id,
      status: "denied",
      request_type: "onboarding_claim",
    });
    const again = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/deny`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(again.statusCode).toBe(409);
  });

  it("approve and deny group_create and group_join under production wsp_ auth", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const createKid = await claimKid(`Theo ${randomUUID().slice(0, 6)}`);
    await verifyHouseholdConsent(createKid.household_id);
    const pendingCreate = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${createKid.device_token}` },
      payload: { kind: "challenge", name: "Prod Squad", game_ids: [SEED_GAME] },
    });
    expect(pendingCreate.statusCode).toBe(202);
    const createId = pendingCreate.json().approval_request_id as string;
    const createParent = await insertParentWithWspToken(pool, createKid.household_id, { coppaVerified: true });
    const approvedCreate = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${createId}/approve`,
      headers: { authorization: `Bearer ${createParent.parentToken}` },
    });
    expect(approvedCreate.statusCode).toBe(200);

    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 6)}`);
    const communityId = (
      await app.inject({
        method: "POST",
        url: "/v1/communities",
        headers: { authorization: `Bearer ${owner.device_token}` },
        payload: { kind: "challenge", name: "Join Target", game_ids: [SEED_GAME] },
      })
    ).json().community.id as string;
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;

    const joinKid = await claimKid(`Theo ${randomUUID().slice(0, 6)}`);
    const joinPending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${joinKid.device_token}` },
      payload: { code },
    });
    expect(joinPending.statusCode).toBe(202);
    const joinId = joinPending.json().approval_request_id as string;
    await verifyHouseholdConsent(joinKid.household_id);
    const denyParent = await insertParentWithWspToken(pool, joinKid.household_id, { coppaVerified: true });
    const deniedJoin = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${joinId}/deny`,
      headers: { authorization: `Bearer ${denyParent.parentToken}` },
    });
    expect(deniedJoin.statusCode).toBe(200);
    expect((deniedJoin.json() as { request_type: string }).request_type).toBe("group_join");
  });

  it("cross-household approve, deny, and list isolation returns 404 and omits foreign rows", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kidA = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    const kidB = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
    const parentA = await insertParentWithWspToken(pool, kidA.household_id, { coppaVerified: true });
    const parentB = await insertParentWithWspToken(pool, kidB.household_id, { coppaVerified: true });

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/parent/approvals/${kidB.parent_approval_request_id}/approve`,
          headers: { authorization: `Bearer ${parentA.parentToken}` },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/parent/approvals/${kidB.parent_approval_request_id}/deny`,
          headers: { authorization: `Bearer ${parentA.parentToken}` },
        })
      ).statusCode,
    ).toBe(404);

    const listA = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals?status=pending",
      headers: { authorization: `Bearer ${parentA.parentToken}` },
    });
    expect(listA.statusCode).toBe(200);
    const idsA = (listA.json() as { approvals: { approval_request_id: string }[] }).approvals.map(
      (r) => r.approval_request_id,
    );
    expect(idsA).toContain(kidA.parent_approval_request_id);
    expect(idsA).not.toContain(kidB.parent_approval_request_id);

    const listB = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals",
      headers: { authorization: `Bearer ${parentB.parentToken}` },
    });
    const idsB = (listB.json() as { approvals: { approval_request_id: string }[] }).approvals.map(
      (r) => r.approval_request_id,
    );
    expect(idsB).toContain(kidB.parent_approval_request_id);
    expect(idsB).not.toContain(kidA.parent_approval_request_id);
  });

  it("GET list returns summaries, aliases only in player_alias, and rejects bad status", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimUnder13(`SecretName ${randomUUID().slice(0, 6)}`);
    await postSet(kid.device_token, kid.player_profile_id, 12);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const list = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals",
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as {
      approvals: {
        request_type: string;
        player_alias: string;
        summary: { held_set_count: number; game_titles: string[] };
      }[];
    };
    const row = body.approvals.find((a) => a.request_type === "onboarding_claim");
    expect(row).toBeTruthy();
    expect(row!.summary.held_set_count).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(body)).not.toContain("SecretName");
    expect(JSON.stringify(body)).not.toMatch(/is_under_13/);

    const badStatus = await app.inject({
      method: "GET",
      url: "/v1/parent/approvals?status=maybe",
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(badStatus.statusCode).toBe(400);
  });

  it("redeem with a fresh invite updates pending group_join payload before approve", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 6)}`);
    const communityId = (
      await app.inject({
        method: "POST",
        url: "/v1/communities",
        headers: { authorization: `Bearer ${owner.device_token}` },
        payload: { kind: "challenge", name: "Refresh Squad", game_ids: [SEED_GAME] },
      })
    ).json().community.id as string;
    const invite1 = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite as { code: string };

    const kid = await claimKid(`Theo ${randomUUID().slice(0, 6)}`);
    const first = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code: invite1.code },
    });
    expect(first.statusCode).toBe(202);
    const approvalId = first.json().approval_request_id as string;

    await pool.query(
      `UPDATE invites SET expires_at = now() - interval '1 hour' WHERE UPPER(code) = UPPER($1)`,
      [invite1.code],
    );

    const invite2 = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite as { code: string };

    const second = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code: invite2.code },
    });
    expect(second.statusCode).toBe(202);
    expect(second.json().approval_request_id).toBe(approvalId);

    const inviteRow = await pool.query<{ invite_id: string }>(
      `SELECT payload->>'invite_id' AS invite_id FROM parent_approval_requests WHERE id = $1::uuid`,
      [approvalId],
    );
    const freshInviteId = (
      await pool.query<{ id: string }>(`SELECT id::text FROM invites WHERE UPPER(code) = UPPER($1)`, [
        invite2.code,
      ])
    ).rows[0]?.id;
    expect(inviteRow.rows[0]?.invite_id).toBe(freshInviteId);

    await verifyHouseholdConsent(kid.household_id);
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(approve.statusCode).toBe(200);
  });

  it("approve after consent revoke fails closed with parent_consent_required", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const createKid = await claimKid(`Theo ${randomUUID().slice(0, 6)}`);
    await verifyHouseholdConsent(createKid.household_id);
    const pending = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${createKid.device_token}` },
      payload: { kind: "challenge", name: "Revoke Gate", game_ids: [SEED_GAME] },
    });
    const approvalId = pending.json().approval_request_id as string;
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = NULL
       WHERE household_id = $1::uuid`,
      [createKid.household_id, ConsentMethod.legacyStubUnverified],
    );
    const { parentToken } = await insertParentWithWspToken(pool, createKid.household_id);
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string }).code).toBe("parent_consent_required");
  });

  it.each(["production", "staging"] as const)(
    "legacy Bearer parent: and wst_ are rejected on list/approve/deny when NODE_ENV=%s",
    async (nodeEnv) => {
      if (skip) {
        return;
      }
      process.env.NODE_ENV = nodeEnv;
      const kid = await claimUnder13(`Theo ${randomUUID().slice(0, 6)}`);
      const parentAccountId = await insertParentAccountFixture(pool, kid.household_id, {
        coppaVerified: true,
      });
      const approvalId = kid.parent_approval_request_id;
      const legacyAuth = { authorization: `Bearer parent:${parentAccountId}` };

      expect(
        (await app.inject({ method: "GET", url: "/v1/parent/approvals", headers: legacyAuth })).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/v1/parent/approvals/${approvalId}/approve`,
            headers: legacyAuth,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/v1/parent/approvals/${approvalId}/deny`,
            headers: legacyAuth,
          })
        ).statusCode,
      ).toBe(401);

      const stillPending = await pool.query<{ status: string }>(
        `SELECT status::text FROM parent_approval_requests WHERE id = $1::uuid`,
        [approvalId],
      );
      expect(stillPending.rows[0]?.status).toBe("pending");

      const deviceAuth = { authorization: `Bearer ${kid.device_token}` };
      expect(
        (await app.inject({ method: "GET", url: "/v1/parent/approvals", headers: deviceAuth })).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/v1/parent/approvals/${approvalId}/approve`,
            headers: deviceAuth,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/v1/parent/approvals/${approvalId}/deny`,
            headers: deviceAuth,
          })
        ).statusCode,
      ).toBe(403);
    },
  );
});
