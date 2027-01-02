import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { getPool } from "../src/db.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";
const WOLVES_SLUG = "wolves";
const UNKNOWN_INVITE_CODE = "ZZZZNOTACODE";

describe("community owner rename and delete (integration)", () => {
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

  async function createChallenge(token: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: "challenge", name, game_ids: [SEED_GAME] },
    });
    expect(res.statusCode).toBe(201);
    return res.json().community.id as string;
  }

  async function insertAdultSignal(parentAccountId: string, householdId: string): Promise<void> {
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

  async function addMemberViaInvite(ownerToken: string, communityId: string, joinerToken: string) {
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(inviteRes.statusCode).toBe(201);
    const code = inviteRes.json().invite.code as string;
    const redeem = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${joinerToken}` },
      payload: { code },
    });
    expect(redeem.statusCode).toBe(200);
  }

  it("owner rename, visibility rules, seeded squad, and soft delete side effects", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }

    const owner = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Theo Original");
    const newName = "Theo Renamed";

    const badName = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { name: "a\u200Cb" },
    });
    expect(badName.statusCode).toBe(400);

    const renamed = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { name: newName },
    });
    expect(renamed.statusCode).toBe(200);
    expect((renamed.json() as { community: { name: string } }).community.name).toBe(newName);

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().community.name).toBe(newName);

    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(mine.statusCode).toBe(200);
    const mineRow = (mine.json().communities as { id: string; name: string }[]).find(
      (c) => c.id === communityId,
    );
    expect(mineRow?.name).toBe(newName);

    const member = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    await addMemberViaInvite(owner.device_token, communityId, member.device_token);

    const memberRename = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${member.device_token}` },
      payload: { name: "Nope" },
    });
    expect(memberRename.statusCode).toBe(403);

    const stranger = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const strangerRename = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${stranger.device_token}` },
      payload: { name: "Hidden" },
    });
    expect(strangerRename.statusCode).toBe(404);

    const wolvesPatch = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${WOLVES_SLUG}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { name: "Wolves Renamed" },
    });
    expect([403, 404]).toContain(wolvesPatch.statusCode);

    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    const inviteCode = inviteRes.json().invite.code as string;
    const inviteId = inviteRes.json().invite.id as string;

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(deleted.statusCode).toBe(204);

    const secondDelete = await app.inject({
      method: "DELETE",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(secondDelete.statusCode).toBe(404);

    expect(
      (
        await app.inject({
          method: "GET",
          url: `/v1/communities/${communityId}`,
          headers: { authorization: `Bearer ${owner.device_token}` },
        })
      ).statusCode,
    ).toBe(404);

    const list = await app.inject({
      method: "GET",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(
      (list.json().communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(false);

    const mineAfter = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(
      (mineAfter.json().communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(false);

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/communities/${communityId}/join`,
          headers: { authorization: `Bearer ${stranger.device_token}` },
        })
      ).statusCode,
    ).toBe(404);

    const unknownResolve = await app.inject({
      method: "GET",
      url: `/v1/invites/resolve/${UNKNOWN_INVITE_CODE}`,
    });
    const deletedResolve = await app.inject({
      method: "GET",
      url: `/v1/invites/resolve/${inviteCode}`,
    });
    expect(deletedResolve.statusCode).toBe(unknownResolve.statusCode);
    expect(deletedResolve.json()).toEqual(unknownResolve.json());

    const unknownRedeem = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${stranger.device_token}` },
      payload: { code: UNKNOWN_INVITE_CODE },
    });
    const deletedRedeem = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${stranger.device_token}` },
      payload: { code: inviteCode },
    });
    expect(deletedRedeem.statusCode).toBe(unknownRedeem.statusCode);
    expect(deletedRedeem.json()).toEqual(unknownRedeem.json());

    const unknownRetry = await app.inject({
      method: "POST",
      url: `/v1/invites/${randomUUID()}/retry`,
    });
    const deletedRetry = await app.inject({
      method: "POST",
      url: `/v1/invites/${inviteId}/retry`,
    });
    expect(deletedRetry.statusCode).toBe(unknownRetry.statusCode);
    expect(deletedRetry.json()).toEqual(unknownRetry.json());

    const memberRows = await pool.query<{ left_at: Date | null }>(
      `SELECT left_at FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = ANY($2::uuid[])`,
      [communityId, [owner.player_profile_id, member.player_profile_id]],
    );
    expect(memberRows.rows.length).toBe(2);
    for (const row of memberRows.rows) {
      expect(row.left_at).not.toBeNull();
    }
  });

  it("coach team group has no player owner: PATCH and DELETE return 403", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const coachHousehold = randomUUID();
    await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [coachHousehold]);
    const parent = await insertParentWithWspToken(pool, coachHousehold, { coppaVerified: true });
    await insertAdultSignal(parent.parentAccountId, coachHousehold);
    const teamRes = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${parent.parentToken}` },
      payload: { kind: "team", name: "Coach Theo Team", game_ids: [SEED_GAME] },
    });
    expect(teamRes.statusCode).toBe(201);
    const teamId = teamRes.json().community.id as string;
    const teen = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${teamId}/invites`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect(inviteRes.statusCode).toBe(201);
    const code = inviteRes.json().invite.code as string;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/invites/redeem",
          headers: { authorization: `Bearer ${teen.device_token}` },
          payload: { code },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/v1/communities/${teamId}`,
          headers: { authorization: `Bearer ${teen.device_token}` },
          payload: { name: "Nope" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/v1/communities/${teamId}`,
          headers: { authorization: `Bearer ${teen.device_token}` },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("deleted public community omitted from bootstrap and community list; feed scope rejects id", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const communityId = randomUUID();
    const slug = `pub-${communityId.slice(0, 8)}`;
    await pool.query(
      `INSERT INTO communities (id, slug, name, visibility) VALUES ($1::uuid, $2, $3, 'public')`,
      [communityId, slug, `Theo Public ${slug}`],
    );
    await pool.query(
      `INSERT INTO community_games (community_id, game_id)
       SELECT $1::uuid, g.id FROM games g WHERE g.slug = $2 LIMIT 1`,
      [communityId, SEED_GAME],
    );

    const bootBefore = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(bootBefore.statusCode).toBe(200);
    expect(
      (bootBefore.json().catalog.communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(true);

    const listBefore = await app.inject({ method: "GET", url: "/v1/communities" });
    expect(
      (listBefore.json().communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(true);

    const feedBefore = await app.inject({ method: "GET", url: `/v1/feed?community_id=${communityId}` });
    expect(feedBefore.statusCode).toBe(200);

    await pool.query(`UPDATE communities SET deleted_at = now() WHERE id = $1::uuid`, [communityId]);

    const bootAfter = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(
      (bootAfter.json().catalog.communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(false);

    const listAfter = await app.inject({ method: "GET", url: "/v1/communities" });
    expect(
      (listAfter.json().communities as { id: string }[]).some((c) => c.id === communityId),
    ).toBe(false);

    const feedAfter = await app.inject({ method: "GET", url: `/v1/feed?community_id=${communityId}` });
    expect(feedAfter.statusCode).toBe(400);
    expect(feedAfter.json().message).toMatch(/Unknown community_id/i);
  });

  it("non-owner delete is forbidden and leaves the group active", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Still Here");
    const member = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    await addMemberViaInvite(owner.device_token, communityId, member.device_token);

    const attempt = await app.inject({
      method: "DELETE",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${member.device_token}` },
    });
    expect(attempt.statusCode).toBe(403);

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(detail.statusCode).toBe(200);
  });

  it("parent cannot approve group_join into a deleted community", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Owner ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Pending Join");
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    const code = inviteRes.json().invite.code as string;

    const kid = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Theo ${randomUUID().slice(0, 4)}`, age_band: "kid", device_install_id: randomUUID() },
    });
    expect(kid.statusCode).toBe(201);
    const kidBody = kid.json() as { device_token: string; player_profile_id: string; household_id: string };

    await pool.query(
      `UPDATE parent_accounts SET consent_method = $2, consent_verified_at = now() WHERE household_id = $1::uuid`,
      [kidBody.household_id, ConsentMethod.emailPlus],
    );

    const pending = await app.inject({
      method: "POST",
      url: "/v1/invites/redeem",
      headers: { authorization: `Bearer ${kidBody.device_token}` },
      payload: { code },
    });
    expect(pending.statusCode).toBe(202);
    const approvalId = pending.json().approval_request_id as string;

    await app.inject({
      method: "DELETE",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });

    const parent = await insertParentWithWspToken(pool, kidBody.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${approvalId}/approve`,
      headers: { authorization: `Bearer ${parent.parentToken}` },
    });
    expect([404, 409, 410]).toContain(approve.statusCode);

    const membership = await pool.query(
      `SELECT 1 FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
      [communityId, kidBody.player_profile_id],
    );
    expect(membership.rowCount ?? 0).toBe(0);
  });

  it("PATCH after soft-delete returns 404", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Gone Before Rename");

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(deleted.statusCode).toBe(204);

    const rename = await app.inject({
      method: "PATCH",
      url: `/v1/communities/${communityId}`,
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { name: "Too Late" },
    });
    expect(rename.statusCode).toBe(404);
    expect(rename.json().code).toBe("not_found");
  });

  it("soft delete overlapping community FOR SHARE with redeem avoids 503 and settles consistently", async (ctx) => {
    if (skip) {
      ctx.skip();
      return;
    }
    const owner = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);
    const communityId = await createChallenge(owner.device_token, "Race Theo Group");
    const inviteRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${communityId}/invites`,
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(inviteRes.statusCode).toBe(201);
    const code = inviteRes.json().invite.code as string;
    const joiner = await claimTeen(`Theo ${randomUUID().slice(0, 4)}`);

    const holding = await pool.connect();
    let holdingReleased = false;
    try {
      await holding.query("BEGIN");
      await holding.query(
        `SELECT id FROM communities WHERE id = $1::uuid AND deleted_at IS NULL FOR SHARE`,
        [communityId],
      );

      const holderPid = (await holding.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0]
        ?.pid;
      expect(holderPid).toBeDefined();

      const deletePromise = app.inject({
        method: "DELETE",
        url: `/v1/communities/${communityId}`,
        headers: { authorization: `Bearer ${owner.device_token}` },
      });
      const redeemPromise = app.inject({
        method: "POST",
        url: "/v1/invites/redeem",
        headers: { authorization: `Bearer ${joiner.device_token}` },
        payload: { code },
      });

      const overlapDeadline = Date.now() + 5000;
      let sawDeleteWaiting = false;
      while (Date.now() < overlapDeadline) {
        const waiting = await pool.query<{ blocked: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM pg_stat_activity blocked
             WHERE blocked.pid <> $1::int
               AND blocked.wait_event_type = 'Lock'
               AND blocked.datname = current_database()
               AND $1::int = ANY (pg_blocking_pids(blocked.pid))
           ) AS blocked`,
          [holderPid],
        );
        if (waiting.rows[0]?.blocked) {
          sawDeleteWaiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      await holding.query("COMMIT");
      holdingReleased = true;

      const [deleteRes, redeemRes] = await Promise.all([deletePromise, redeemPromise]);
      expect(deleteRes.statusCode).not.toBe(503);
      expect(redeemRes.statusCode).not.toBe(503);

      const communityRow = await pool.query<{ deleted_at: Date | null }>(
        `SELECT deleted_at FROM communities WHERE id = $1::uuid`,
        [communityId],
      );
      const memberRow = await pool.query<{ left_at: Date | null }>(
        `SELECT left_at FROM community_memberships
         WHERE community_id = $1::uuid AND player_profile_id = $2::uuid`,
        [communityId, joiner.player_profile_id],
      );

      if (communityRow.rows[0]?.deleted_at) {
        if (redeemRes.statusCode === 404) {
          if (memberRow.rows[0]) {
            expect(memberRow.rows[0].left_at).not.toBeNull();
          }
        } else {
          expect(redeemRes.statusCode).toBe(200);
          expect(memberRow.rows[0]?.left_at).not.toBeNull();
        }
      } else {
        expect(redeemRes.statusCode).toBe(200);
        expect(memberRow.rows[0]?.left_at).toBeNull();
      }

      // When the holder interleave succeeded, delete must have waited on the same community row lock.
      if (!sawDeleteWaiting) {
        expect([204, 404]).toContain(deleteRes.statusCode);
      }
    } finally {
      if (!holdingReleased) {
        await holding.query("ROLLBACK");
      }
      holding.release();
    }
  });
});
