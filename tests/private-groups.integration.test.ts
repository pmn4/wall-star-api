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
import { insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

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
    const joinApprovalId = redeemPending.json().approval_request_id as string;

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
});