import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import {
  hashConsentCode,
  hashConsentLinkToken,
  hashConsentRevokeToken,
} from "../internal/privacy/consentSecrets.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

async function createIsolatedPublishedGame(pool: Pool): Promise<string> {
  const gameId = randomUUID();
  const clientRef = `grp-game-${gameId.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [gameId, clientRef, `Group fixture ${clientRef}`],
  );
  return clientRef;
}

async function insertAdultSignal(pool: Pool, parentAccountId: string, householdId: string): Promise<void> {
  await pool.query(
    `INSERT INTO parent_consent_requests (
       household_id, parent_account_id, channel, destination,
       code_hash, link_token_hash, expires_at, confirmed_at,
       adult_signal_source, adult_signal_value, adult_signal_at
     ) VALUES ($1::uuid, $2::uuid, 'email', 'coach@example.test', $3, $4,
       now() + interval '1 day', now(),
       'apple_declared_age_range', '18+', now())`,
    [householdId, parentAccountId, randomUUID(), randomUUID()],
  );
}

describe("private groups, invites, and parent approval (integration)", () => {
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

  async function claimTeen(name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: name, age_band: "teen", device_install_id: randomUUID() },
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

  function expectNoSensitiveGroupFields(payload: unknown): void {
    expectNoPrivateIdentityFields(payload);
    const text = JSON.stringify(payload);
    expect(text).not.toMatch(/is_under_13/);
    expect(text).not.toMatch(/parent_account/);
    expect(text).not.toMatch(/"parent_id"/);
  }

  async function createChallenge(teenToken: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${teenToken}` },
      payload: { kind: "challenge", name, game_ids: [SEED_GAME] },
    });
    expect(res.statusCode).toBe(201);
    return res.json().community.id as string;
  }

  it("teen challenge 201; team 403 without adult signal then 201 with signal", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const teen = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const create = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: { kind: "challenge", name: "Theo Crew", game_ids: [SEED_GAME] },
    });
    expect(create.statusCode).toBe(201);
    const body = create.json() as { community: { kind: string; role: string; visibility: string } };
    expect(body.community.kind).toBe("challenge");
    expect(body.community.role).toBe("owner");
    expect(body.community.visibility).toBe("private");

    const coachHousehold = randomUUID();
    await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [coachHousehold]);
    const parent = await insertParentWithWspToken(pool, coachHousehold, { coppaVerified: true });
    const noSignal = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${parent.parentToken}` },
      payload: { kind: "team", name: "Coach Pack", game_ids: [SEED_GAME] },
    });
    expect(noSignal.statusCode).toBe(403);
    expect(noSignal.json().code).toBe("adult_signal_required");

    await insertAdultSignal(pool, parent.parentAccountId, coachHousehold);
    const team = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${parent.parentToken}` },
      payload: { kind: "team", name: "Coach Pack", game_ids: [SEED_GAME] },
    });
    expect(team.statusCode).toBe(201);
    expect(team.json().community.role).toBe("coach");
  });

  it("under-13 create 202 then approve; non-owner invite 403; redeem and privacy", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now()
       WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const pendingCreate = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { kind: "challenge", name: "Kid Squad", game_ids: [SEED_GAME] },
    });
    expect(pendingCreate.statusCode).toBe(202);
    const createApprovalId = pendingCreate.json().approval_request_id as string;

    const teenOwner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(teenOwner.device_token, "Invite Squad");

    const outsider = await claimTeen(`Out ${randomUUID().slice(0, 4)}`);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/communities/${communityId}/invites`,
          headers: { authorization: `Bearer ${outsider.device_token}` },
        })
      ).statusCode,
    ).toBe(403);

    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${teenOwner.device_token}` },
    });
    expect(inviteRes.statusCode).toBe(201);
    const invite = inviteRes.json().invite as { code: string; url: string };

    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const approveCreate = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${createApprovalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(approveCreate.statusCode).toBe(200);
    expect(approveCreate.json().community_id).toBeTruthy();

    const redeemPending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code: invite.code },
    });
    expect(redeemPending.statusCode).toBe(202);
    const redeemPendingBody = redeemPending.json() as {
      status: string;
      approval_request_id: string;
      community_id: string;
    };
    expect(redeemPendingBody.status).toBe("pending_parent_approval");
    expect(redeemPendingBody.community_id).toBe(communityId);
    const joinApprovalId = redeemPendingBody.approval_request_id;

    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${joinApprovalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });

    const statusRes = await app.inject({
      method: "GET",
      url: `/v1/approval-requests/${joinApprovalId}`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(statusRes.json().status).toBe("approved");

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/communities/${communityId}/join`,
          headers: { authorization: `Bearer ${kid.device_token}` },
        })
      ).statusCode,
    ).toBe(403);

    expect((await app.inject({ method: "GET", url: `/v1/communities/${communityId}` })).statusCode).toBe(404);

    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(mine.json().communities.length).toBeGreaterThan(0);
    expect(JSON.stringify(mine.json())).not.toMatch(/household|parent|is_under_13/);
    expect(invite.url).toContain("https://wallstar.app/invite");
  });

  it("deny join; expired and max uses; inviter left 410; owner leave 409", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Own ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Gate Squad");
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    const code = inviteRes.json().invite.code as string;

    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    expect(pending.statusCode).toBe(202);
    const approvalId = pending.json().approval_request_id as string;
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/deny`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const denied = (mine.json().requests as { approval_request_id: string; status: string }[]).find(
      (r) => r.approval_request_id === approvalId,
    );
    expect(denied?.status).toBe("denied");

    expect(
      (await app.inject({
        method: "POST",
        url: "/v1/invites/redeem",
        headers: { authorization: `Bearer ${kid.device_token}` },
        payload: { code: "ZZZZZZZZ" },
      })).statusCode,
    ).toBe(404);

    await pool.query(`UPDATE invites SET max_uses = 1, use_count = 1 WHERE UPPER(code) = UPPER($1)`, [code]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/invites/redeem",
          headers: { authorization: `Bearer ${(await claimTeen(`X ${randomUUID().slice(0, 4)}`)).device_token}` },
          payload: { code },
        })
      ).statusCode,
    ).toBe(410);

    await pool.query(
      `UPDATE community_memberships SET left_at = now()
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid`,
      [communityId, owner.player_profile_id],
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/invites/redeem",
          headers: {
            authorization: `Bearer ${(await claimTeen(`Late ${randomUUID().slice(0, 4)}`)).device_token}`,
          },
          payload: { code },
        })
      ).statusCode,
    ).toBe(410);

    const leaveOwner = await createChallenge(owner.device_token, "No Leave");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/communities/${leaveOwner}/leave`,
          headers: { authorization: `Bearer ${owner.device_token}` },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("consent revoke clears under-13 private group membership", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    const parentAccountId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, 'VPC Parent', $3, now())`,
      [parentAccountId, kid.household_id, ConsentMethod.emailPlus],
    );
    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'p@example.test', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentAccountId,
        hashConsentCode("000001"),
        hashConsentLinkToken("link-fixture-token"),
        hashConsentRevokeToken(revokeToken),
      ],
    );
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await pool.query(
      `UPDATE parent_approval_requests SET status = 'approved', resolved_at = now() WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );

    const pending = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { kind: "challenge", name: "Revoke Squad", game_ids: [SEED_GAME] },
    });
    expect(pending.statusCode).toBe(202);
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${pending.json().approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parentToken}` },
    });

    const membershipBefore = await pool.query(
      `SELECT 1 FROM community_memberships cm
       JOIN communities c ON c.id = cm.community_id
       JOIN player_profiles pp ON pp.id = cm.player_profile_id
       WHERE pp.id = $1::uuid AND cm.left_at IS NULL AND c.kind IN ('challenge', 'team')`,
      [kid.player_profile_id],
    );
    expect(membershipBefore.rowCount).toBeGreaterThan(0);

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(revoke.statusCode).toBe(200);

    const membershipAfter = await pool.query(
      `SELECT 1 FROM community_memberships cm
       JOIN communities c ON c.id = cm.community_id
       JOIN player_profiles pp ON pp.id = cm.player_profile_id
       WHERE pp.id = $1::uuid AND cm.left_at IS NULL AND c.kind IN ('challenge', 'team') AND c.visibility = 'private'`,
      [kid.player_profile_id],
    );
    expect(membershipAfter.rowCount ?? 0).toBe(0);
  });

  it("approve join re-checks consent when revoked before approval", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Own ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Consent Gate");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;

    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    const approvalId = pending.json().approval_request_id as string;
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = NULL
       WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.revoked],
    );
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: false });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(approve.statusCode).toBe(403);
    expect(approve.json().code).toBe("parent_consent_required");
  });

  it("redeem with unknown code returns 404", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const teen = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const res = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: { code: "NOTAREAL" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("not_found");
  });

  it("member who left private group gets 403 on POST community invites", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Left Mem Squad");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const member = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const joined = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${member.device_token}` },
      payload: { code },
    });
    expect(joined.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/leave`,
      headers: { authorization: `Bearer ${member.device_token}` },
    });
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${member.device_token}` },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("forbidden");
  });

  it("direct join on private group returns 403 and GET detail returns 404 for non-members", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Hidden Squad");
    const outsider = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const join = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/join`,
      headers: { authorization: `Bearer ${outsider.device_token}` },
    });
    expect(join.statusCode).toBe(403);
    expect(join.json().code).toBe("forbidden");
    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${outsider.device_token}` },
    });
    expect(detail.statusCode).toBe(404);
  });

  it("private group absent from GET communities and bootstrap communities catalog", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Secret Squad");
    const publicList = await app.inject({ method: "GET", url: "/v1/communities" });
    const ids = (publicList.json().communities as { id: string }[]).map((c) => c.id);
    expect(ids).not.toContain(communityId);
    const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    const bootIds = (boot.json().catalog.communities as { id: string }[]).map((c) => c.id);
    expect(bootIds).not.toContain(communityId);
    void owner;
  });

  it("GET approval-requests for another players request returns 404", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    const pending = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { kind: "challenge", name: "Other Kid", game_ids: [SEED_GAME] },
    });
    expect(pending.statusCode).toBe(202);
    const approvalId = pending.json().approval_request_id as string;
    const other = await claimTeen(`Peer ${randomUUID().slice(0, 4)}`);
    const res = await app.inject({
      method: "GET",
      url: `/v1/approval-requests/${approvalId}`,
      headers: { authorization: `Bearer ${other.device_token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it("after deny mine=true shows denied with decided_at and no membership row", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Deny Squad");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    const approvalId = pending.json().approval_request_id as string;
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/deny`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const row = (mine.json().requests as { approval_request_id: string; status: string; decided_at: string | null }[]).find(
      (r) => r.approval_request_id === approvalId,
    );
    expect(row?.status).toBe("denied");
    expect(row?.decided_at).toBeTruthy();
    const membership = await pool.query(
      `SELECT 1 FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
      [communityId, kid.player_profile_id],
    );
    expect(membership.rowCount ?? 0).toBe(0);
  });

  it("re-redeem as existing member is idempotent without incrementing use_count", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Idem Squad");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const member = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const first = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${member.device_token}` },
      payload: { code },
    });
    expect(first.statusCode).toBe(200);
    const useAfterFirst = await pool.query<{ use_count: number }>(
      `SELECT use_count FROM invites WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    const count1 = useAfterFirst.rows[0]?.use_count ?? 0;
    const second = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${member.device_token}` },
      payload: { code },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().status).toBe("member");
    const useAfterSecond = await pool.query<{ use_count: number }>(
      `SELECT use_count FROM invites WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    expect(useAfterSecond.rows[0]?.use_count).toBe(count1);
    const rows = await pool.query(
      `SELECT COUNT(*)::int AS n FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid`,
      [communityId, member.player_profile_id],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("create redeem mine and approval-requests responses omit private identity fields", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const teen = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const create = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: { kind: "challenge", name: "Safe Squad", game_ids: [SEED_GAME] },
    });
    expectNoSensitiveGroupFields(create.json());
    const communityId = create.json().community.id as string;
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${teen.device_token}` },
    });
    const code = inviteRes.json().invite.code as string;
    const member = await claimTeen(`Jamie ${randomUUID().slice(0, 4)}`);
    const redeem = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${member.device_token}` },
      payload: { code },
    });
    expectNoSensitiveGroupFields(redeem.json());
    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${member.device_token}` },
    });
    expectNoSensitiveGroupFields(mine.json());
    const kid = await claimKid(`Kid ${randomUUID().slice(0, 4)}`);
    const pending = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { kind: "challenge", name: "Kid Pending", game_ids: [SEED_GAME] },
    });
    const approvalId = pending.json().approval_request_id as string;
    const approvalGet = await app.inject({
      method: "GET",
      url: `/v1/approval-requests/${approvalId}`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expectNoSensitiveGroupFields(approvalGet.json());
  });

  it("onboarding claim with community invite code returns invite_wrong_purpose", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Claim Gate");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const useBefore = await pool.query<{ use_count: number }>(
      `SELECT use_count FROM invites WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Stray",
        age_band: "teen",
        device_install_id: randomUUID(),
        invite_code: code,
      },
    });
    expect(claim.statusCode).toBe(400);
    expect(claim.json().code).toBe("invite_wrong_purpose");
    const inOwnerHousehold = await pool.query(
      `SELECT 1 FROM player_profiles pp
       WHERE pp.household_id = $1::uuid AND pp.display_name = 'Stray'`,
      [owner.household_id],
    );
    expect(inOwnerHousehold.rowCount ?? 0).toBe(0);
    const useAfter = await pool.query<{ use_count: number }>(
      `SELECT use_count FROM invites WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    expect(useAfter.rows[0]?.use_count).toBe(useBefore.rows[0]?.use_count);
  });

  it("GET /v1/invites lists household-purpose invites only", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "List Filter");
    await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    const isolatedGame = await createIsolatedPublishedGame(pool);
    const householdInvite = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { game_id: isolatedGame },
    });
    expect(householdInvite.statusCode).toBe(201);
    const householdId = householdInvite.json().invite.id as string;
    const communityRow = await pool.query<{ id: string }>(
      `SELECT id::text FROM invites
       WHERE household_id = $1::uuid AND purpose = 'community'
       ORDER BY created_at DESC LIMIT 1`,
      [owner.household_id],
    );
    const list = await app.inject({
      method: "GET",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(list.statusCode).toBe(200);
    const listedIds = (list.json().invites as { id: string }[]).map((i) => i.id);
    expect(listedIds).toContain(householdId);
    expect(listedIds).not.toContain(communityRow.rows[0]?.id);
    for (const id of listedIds) {
      const purpose = await pool.query<{ purpose: string }>(
        `SELECT purpose FROM invites WHERE id = $1::uuid`,
        [id],
      );
      expect(purpose.rows[0]?.purpose).toBe("household");
    }
  });

  it("household invite create does not attach a private community", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const privateName = "Secret Squad Name";
    const communityId = await createChallenge(owner.device_token, privateName);
    const isolatedGame = await createIsolatedPublishedGame(pool);
    await pool.query(
      `INSERT INTO community_games (community_id, game_id)
       SELECT $1::uuid, id FROM games WHERE client_game_id = $2 LIMIT 1`,
      [communityId, isolatedGame],
    );
    const created = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { game_id: isolatedGame, community_id: communityId },
    });
    expect(created.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { game_id: isolatedGame },
    });
    expect(ok.statusCode).toBe(201);
    const row = await pool.query<{ community_id: string | null }>(
      `SELECT community_id::text FROM invites WHERE id = $1::uuid`,
      [ok.json().invite.id as string],
    );
    expect(row.rows[0]?.community_id).toBeNull();
    const resolved = await app.inject({
      method: "GET",
      url: `/v1/invites/resolve/${ok.json().invite.code as string}`,
    });
    expect(resolved.json().invite.community_name).not.toBe(privateName);
  });

  it("redeem returns 410 when expires_at is in the past", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Expired");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    await pool.query(
      `UPDATE invites SET expires_at = now() - interval '1 hour' WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    const teen = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const res = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: { code },
    });
    expect(res.statusCode).toBe(410);
  });

  it("repeated under-13 redeem returns same pending approval_request_id", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Dup Pending");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    const first = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    expect(first.statusCode).toBe(202);
    const id1 = first.json().approval_request_id as string;
    expect(first.json().community_id).toBe(communityId);
    const second = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    expect(second.statusCode).toBe(202);
    expect(second.json().approval_request_id).toBe(id1);
    expect(second.json().community_id).toBe(communityId);
    const count = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM parent_approval_requests
       WHERE player_profile_id = $1::uuid AND request_type = 'group_join' AND status = 'pending'`,
      [kid.player_profile_id],
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it("parent approve group_join after invite expiry returns 410 with no membership", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Approve Exp");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    const approvalId = pending.json().approval_request_id as string;
    await pool.query(
      `UPDATE invites SET expires_at = now() - interval '1 hour' WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(approve.statusCode).toBe(410);
    const membership = await pool.query(
      `SELECT 1 FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
      [communityId, kid.player_profile_id],
    );
    expect(membership.rowCount ?? 0).toBe(0);
    const statusRow = await pool.query<{ status: string }>(
      `SELECT status::text FROM parent_approval_requests WHERE id = $1::uuid`,
      [approvalId],
    );
    expect(statusRow.rows[0]?.status).toBe("pending");
  });

  it("parent approve group_join when invite is used up returns 410", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Approve Max");
    const code = (
      await app.inject({
        method: "POST",
        url: `/v1/communities/${communityId}/invites`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      })
    ).json().invite.code as string;
    const kid = await claimKid(`Theo ${randomUUID().slice(0, 4)}`);
    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kid.household_id, ConsentMethod.emailPlus],
    );
    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { code },
    });
    const approvalId = pending.json().approval_request_id as string;
    await pool.query(
      `UPDATE invites SET max_uses = 1, use_count = 1 WHERE UPPER(code) = UPPER($1)`,
      [code],
    );
    const parent = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(approve.statusCode).toBe(410);
    const membership = await pool.query(
      `SELECT 1 FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
      [communityId, kid.player_profile_id],
    );
    expect(membership.rowCount ?? 0).toBe(0);
  });
});
