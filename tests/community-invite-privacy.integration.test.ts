import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { getPool } from "../src/db.js";
import {
  restoreConsentFlags,
  setAllowUnverifiedU13Consent,
  snapshotConsentFlags,
  type ConsentFlagSnapshot,
} from "./consentFlagEnv.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const WOLVES_SLUG = "wolves";
const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";
const SEED_GAME = "game-team-wed";

type DualCommunityGameFixture = {
  gameClientRef: string;
  gameId: string;
  communityAId: string;
  communityBId: string;
  slugA: string;
  slugB: string;
};

async function createGameWithTwoLinkedCommunities(pool: Pool): Promise<DualCommunityGameFixture> {
  const communityAId = "a0000100-0000-4000-8000-000000000001";
  const communityBId = "b0000100-0000-4000-8000-000000000002";
  const gameId = randomUUID();
  const gameClientRef = `dual-squad-game-${gameId.slice(0, 8)}`;
  const slugA = `dual-squad-a-${communityAId.slice(0, 8)}`;
  const slugB = `dual-squad-b-${communityBId.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO communities (id, slug, name) VALUES
     ($1::uuid, $3, 'Dual A Squad'),
     ($2::uuid, $4, 'Dual B Squad')
     ON CONFLICT (id) DO NOTHING`,
    [communityAId, communityBId, slugA, slugB],
  );
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [gameId, gameClientRef, `Dual community game ${gameClientRef}`],
  );
  await pool.query(
    `INSERT INTO community_games (community_id, game_id) VALUES ($1::uuid, $3::uuid), ($2::uuid, $3::uuid)
     ON CONFLICT DO NOTHING`,
    [communityAId, communityBId, gameId],
  );
  return { gameClientRef, gameId, communityAId, communityBId, slugA, slugB };
}

async function createIsolatedPublishedGame(pool: Pool): Promise<string> {
  const gameId = randomUUID();
  const clientRef = `privacy-game-${gameId.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [gameId, clientRef, `Privacy fixture ${clientRef}`],
  );
  return clientRef;
}

describe("community join and invite-create privacy (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;
  let flagSnap: ConsentFlagSnapshot;

  beforeAll(async () => {
    flagSnap = snapshotConsentFlags();
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  afterEach(() => {
    restoreConsentFlags(flagSnap);
  });

  afterAll(async () => {
    restoreConsentFlags(flagSnap);
    await app.close();
  });

  async function claimTeen(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "teen", device_install_id: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string; household_id: string };
  }

  async function claimUnder13(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "under13", device_install_id: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string; household_id: string };
  }

  async function joinCommunity(deviceToken: string, slug = WOLVES_SLUG) {
    return app.inject({
      method: "POST",
      url: `/v1/communities/${slug}/join`,
      headers: { authorization: `Bearer ${deviceToken}` },
    });
  }

  async function leaveCommunity(deviceToken: string, slug = WOLVES_SLUG) {
    return app.inject({
      method: "POST",
      url: `/v1/communities/${slug}/leave`,
      headers: { authorization: `Bearer ${deviceToken}` },
    });
  }

  function createInvite(deviceToken: string, payload: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${deviceToken}` },
      payload,
    });
  }

  async function countMembership(communityId: string, playerId: string): Promise<number> {
    const res = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
      [communityId, playerId],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async function countInvitesForHousehold(householdId: string): Promise<number> {
    const res = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM invites WHERE household_id = $1::uuid`,
      [householdId],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  it("under-13 without VPC: join is 403 parent_consent_required and leaves no membership row", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`Join Block ${randomUUID().slice(0, 6)}`);
    const before = await countMembership(WOLVES_COMMUNITY_ID, kid.player_profile_id);

    const join = await joinCommunity(kid.device_token);
    expect(join.statusCode).toBe(403);
    expect((join.json() as { code: string }).code).toBe("parent_consent_required");
    expect(await countMembership(WOLVES_COMMUNITY_ID, kid.player_profile_id)).toBe(before);
  });

  it("under-13 without VPC: invite-create is 403 and writes no invite row", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`Invite Block ${randomUUID().slice(0, 6)}`);
    const invitesBefore = await countInvitesForHousehold(kid.household_id);

    const res = await createInvite(kid.device_token, {
      game_id: SEED_GAME,
      community_id: WOLVES_COMMUNITY_ID,
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("parent_consent_required");
    expect(await countInvitesForHousehold(kid.household_id)).toBe(invitesBefore);
  });

  it("under-13 with verified VPC: join 200 and invite-create 201 when a community member", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`VPC OK ${randomUUID().slice(0, 6)}`);
    await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });

    const join = await joinCommunity(kid.device_token);
    expect(join.statusCode).toBe(200);

    const invite = await createInvite(kid.device_token, {
      game_id: SEED_GAME,
      community_id: WOLVES_COMMUNITY_ID,
    });
    expect(invite.statusCode).toBe(201);
  });

  it("with ALLOW_UNVERIFIED_U13_CONSENT on, unverified household passes the same gate as canPublishForPlayer", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13(`Unverified Flag ${randomUUID().slice(0, 6)}`);
    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method)
       VALUES ($1::uuid, $2::uuid, 'Self Parent', $3)`,
      [parentId, kid.household_id, ConsentMethod.unverified],
    );

    const join = await joinCommunity(kid.device_token);
    expect(join.statusCode).toBe(200);

    const invite = await createInvite(kid.device_token, {
      game_id: SEED_GAME,
      community_id: WOLVES_COMMUNITY_ID,
    });
    expect(invite.statusCode).toBe(201);

    setAllowUnverifiedU13Consent(false);
    const blocked = await claimUnder13(`Unverified Off ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method)
       VALUES ($1::uuid, $2::uuid, 'Self Parent', $3)`,
      [randomUUID(), blocked.household_id, ConsentMethod.unverified],
    );
    const joinBlocked = await joinCommunity(blocked.device_token);
    expect(joinBlocked.statusCode).toBe(403);
    expect((joinBlocked.json() as { code: string }).code).toBe("parent_consent_required");
  });

  it("teen 13+ join and invite-create remain allowed for community members", async () => {
    if (skip) {
      return;
    }
    const teen = await claimTeen(`Teen Gate ${randomUUID().slice(0, 6)}`);
    expect((await joinCommunity(teen.device_token)).statusCode).toBe(200);
    expect(
      (
        await createInvite(teen.device_token, {
          game_id: SEED_GAME,
          community_id: WOLVES_COMMUNITY_ID,
        })
      ).statusCode,
    ).toBe(201);
  });

  it("with community_id omitted, picks a linked community where the caller is a member (not lexicographic first)", async () => {
    if (skip) {
      return;
    }
    const fixture = await createGameWithTwoLinkedCommunities(pool);
    const teen = await claimTeen(`Dual Member B ${randomUUID().slice(0, 6)}`);
    const joinB = await app.inject({
      method: "POST",
      url: `/v1/communities/${fixture.slugB}/join`,
      headers: { authorization: `Bearer ${teen.device_token}` },
    });
    expect(joinB.statusCode).toBe(200);

    const created = await createInvite(teen.device_token, { game_id: fixture.gameClientRef });
    expect(created.statusCode).toBe(201);
    const inviteId = (created.json() as { invite: { id: string } }).invite.id;
    const stored = await pool.query<{ community_id: string }>(
      `SELECT community_id::text FROM invites WHERE id = $1::uuid`,
      [inviteId],
    );
    expect(stored.rows[0]?.community_id).toBe(fixture.communityBId);
    expect(stored.rows[0]?.community_id).not.toBe(fixture.communityAId);
  });

  it("with community_id omitted and no membership on any linked community, returns 403 forbidden", async () => {
    if (skip) {
      return;
    }
    const fixture = await createGameWithTwoLinkedCommunities(pool);
    const outsider = await claimTeen(`Dual Outsider ${randomUUID().slice(0, 6)}`);
    const res = await createInvite(outsider.device_token, { game_id: fixture.gameClientRef });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("forbidden");
  });

  it("invite-create by non-member of target community returns 403 forbidden; member returns 201", async () => {
    if (skip) {
      return;
    }
    const outsider = await claimTeen(`Outsider ${randomUUID().slice(0, 6)}`);
    const blocked = await createInvite(outsider.device_token, {
      game_id: SEED_GAME,
      community_id: WOLVES_COMMUNITY_ID,
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string }).code).toBe("forbidden");

    await joinCommunity(outsider.device_token);
    const ok = await createInvite(outsider.device_token, {
      game_id: SEED_GAME,
      community_id: WOLVES_COMMUNITY_ID,
    });
    expect(ok.statusCode).toBe(201);
  });

  it("household-scoped invite (game without community_games) skips membership but still applies under-13 consent", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const gameRef = await createIsolatedPublishedGame(pool);
    const kid = await claimUnder13(`Household Invite ${randomUUID().slice(0, 6)}`);
    const withoutConsent = await createInvite(kid.device_token, { game_id: gameRef });
    expect(withoutConsent.statusCode).toBe(403);
    expect((withoutConsent.json() as { code: string }).code).toBe("parent_consent_required");

    await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const withConsent = await createInvite(kid.device_token, { game_id: gameRef });
    expect(withConsent.statusCode).toBe(201);
    const inviteId = (withConsent.json() as { invite: { id: string } }).invite.id;
    const stored = await pool.query<{ community_id: string | null }>(
      `SELECT community_id::text FROM invites WHERE id = $1::uuid`,
      [inviteId],
    );
    expect(stored.rows[0]?.community_id ?? null).toBeNull();
  });

  it("under-13 without VPC can still leave a community", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const teen = await claimTeen(`Leave Seed ${randomUUID().slice(0, 6)}`);
    await joinCommunity(teen.device_token);

    const kid = await claimUnder13(`Leave Kid ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO community_memberships (community_id, player_profile_id, role, left_at)
       VALUES ($1::uuid, $2::uuid, 'member', NULL)
       ON CONFLICT (community_id, player_profile_id) DO UPDATE SET left_at = NULL`,
      [WOLVES_COMMUNITY_ID, kid.player_profile_id],
    );

    const leave = await leaveCommunity(kid.device_token);
    expect(leave.statusCode).toBe(200);
    expect((leave.json() as { status: string }).status).toBe("left");
  });
});
