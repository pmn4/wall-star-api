import { randomUUID } from "node:crypto";

import type { Pool, QueryResult } from "pg";
import type { QueryConfig, QueryArrayConfig, Submitable } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import {
  armTestProbeZeroCollisionForGame,
  clearTestProbeZeroCollisionForGame,
  deriveEphemeralLeaderboardAlias,
} from "../src/games/leaderboardAlias.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";

const WOLVES_SLUG = "wolves";
const SEED_GAME = "game-team-wed";

type IsolatedCommunity = {
  communityId: string;
  slug: string;
  gameId: string;
  gameClientRef: string;
};

async function createIsolatedCommunityWithGame(pool: Pool): Promise<IsolatedCommunity> {
  const communityId = randomUUID();
  const gameId = randomUUID();
  const slug = `test-squad-${communityId.slice(0, 8)}`;
  const gameClientRef = `test-game-${gameId.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO communities (id, slug, name) VALUES ($1::uuid, $2, $3)`,
    [communityId, slug, `Isolation Squad ${slug}`],
  );
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [gameId, gameClientRef, `Isolation game ${gameClientRef}`],
  );
  await pool.query(
    `INSERT INTO community_games (community_id, game_id) VALUES ($1::uuid, $2::uuid)`,
    [communityId, gameId],
  );
  return { communityId, slug, gameId, gameClientRef };
}

async function enableLeaderboardForPlayer(
  pool: Pool,
  playerId: string,
  householdId: string,
): Promise<void> {
  await pool.query(
    `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
    [householdId],
  );
  await pool.query(
    `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
     VALUES ($1::uuid, true)
     ON CONFLICT (player_profile_id)
     DO UPDATE SET show_on_leaderboard = true`,
    [playerId],
  );
}

describe("communities (integration)", () => {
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

  async function claimTeen(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
  }

  async function postPublishedSet(
    token: string,
    playerId: string,
    gameRef: string,
    reps: number,
  ): Promise<void> {
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: playerId,
        game_id: gameRef,
        total_reps: reps,
        duration_seconds: 45,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("posted");
  }

  async function countQueriesDuring(run: () => Promise<unknown>): Promise<number> {
    const original = pool.query.bind(pool) as (
      queryTextOrConfig: string | QueryConfig | QueryArrayConfig,
      values?: unknown[],
    ) => Promise<QueryResult>;
    let count = 0;
    (pool as Pool).query = ((
      queryTextOrConfig: string | QueryConfig | QueryArrayConfig,
      values?: unknown[],
    ) => {
      count += 1;
      return original(queryTextOrConfig, values);
    }) as typeof pool.query;
    try {
      await run();
      return count;
    } finally {
      (pool as Pool).query = original as (queryText: string | Submitable) => Promise<QueryResult>;
    }
  }

  async function addSecondPlayerOnInstall(
    firstToken: string,
    installId: string,
    displayName: string,
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/households/me/players",
      headers: { authorization: `Bearer ${firstToken}` },
      payload: { display_name: displayName, age_band: "teen", device_install_id: installId },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string };
  }

  it("?mine=true lists standard squads after join and drops them after leave", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Theo ${randomUUID().slice(0, 8)}`);
    const join = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(join.statusCode).toBe(200);

    const mineJoined = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(mineJoined.statusCode).toBe(200);
    const joinedRow = (
      mineJoined.json() as { communities: { name: string; kind: string; role: string }[] }
    ).communities.find((c) => c.name === "Wolves Squad");
    expect(joinedRow).toBeDefined();
    expect(joinedRow!.kind).toBe("standard");
    expect(joinedRow!.role).toBe("member");

    const leave = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(leave.statusCode).toBe(200);

    const mineLeft = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(mineLeft.statusCode).toBe(200);
    const afterLeave = (mineLeft.json() as { communities: { name: string }[] }).communities;
    expect(afterLeave.some((c) => c.name === "Wolves Squad")).toBe(false);
  });

  it("is_member on list and detail when device-authenticated; omitted without token", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const player = await claimTeen(`Theo ${randomUUID().slice(0, 8)}`);

    const anonList = await app.inject({ method: "GET", url: "/v1/communities" });
    expect(anonList.statusCode).toBe(200);
    for (const c of (anonList.json() as { communities: Record<string, unknown>[] }).communities) {
      expect(c).not.toHaveProperty("is_member");
    }

    const anonDetail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
    });
    expect(anonDetail.statusCode).toBe(200);
    expect((anonDetail.json() as { community: Record<string, unknown> }).community).not.toHaveProperty(
      "is_member",
    );

    const authedBeforeJoin = await app.inject({
      method: "GET",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(authedBeforeJoin.statusCode).toBe(200);
    const listBefore = (authedBeforeJoin.json() as { communities: { slug: string; is_member: boolean }[] })
      .communities;
    expect(listBefore.find((c) => c.slug === isolated.slug)?.is_member).toBe(false);
    expect(listBefore.find((c) => c.slug === WOLVES_SLUG)?.is_member).toBe(false);

    await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });

    const authedList = await app.inject({
      method: "GET",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    const listAfter = (authedList.json() as { communities: { slug: string; is_member: boolean }[] }).communities;
    expect(listAfter.find((c) => c.slug === WOLVES_SLUG)?.is_member).toBe(true);
    expect(listAfter.find((c) => c.slug === isolated.slug)?.is_member).toBe(false);

    const detailJoined = await app.inject({
      method: "GET",
      url: `/v1/communities/${WOLVES_SLUG}`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect((detailJoined.json() as { community: { is_member: boolean } }).community.is_member).toBe(true);

    const detailNotJoined = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect((detailNotJoined.json() as { community: { is_member: boolean } }).community.is_member).toBe(false);
  });

  it("?mine=true uses the group title for private challenges and never exposes private_group_name", async () => {
    if (skip) {
      return;
    }
    const groupTitle = "Fixture Crew";
    const parentOnlyLabel = "ParentOnlyLabel";
    const owner = await claimTeen(`Theo ${randomUUID().slice(0, 8)}`);
    const create = await app.inject({
      method: "POST",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${owner.device_token}` },
      payload: { kind: "challenge", name: groupTitle, game_ids: [SEED_GAME] },
    });
    expect(create.statusCode).toBe(201);
    const { parentToken } = await insertParentWithWspToken(pool, owner.household_id, { coppaVerified: true });
    const patchVisible = await app.inject({
      method: "PATCH",
      url: `/v1/parent/players/${owner.player_profile_id}/private-group-name`,
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { private_group_name_visible: true, private_group_name: parentOnlyLabel },
    });
    expect(patchVisible.statusCode).toBe(200);

    const mineVisible = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(mineVisible.statusCode).toBe(200);
    const mineBody = mineVisible.json() as { communities: { name: string; kind: string }[] };
    expect(mineBody.communities.some((c) => c.kind === "challenge" && c.name === groupTitle)).toBe(true);
    expect(JSON.stringify(mineBody)).not.toContain(parentOnlyLabel);

    const patchHidden = await app.inject({
      method: "PATCH",
      url: `/v1/parent/players/${owner.player_profile_id}/private-group-name`,
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { private_group_name_visible: false },
    });
    expect(patchHidden.statusCode).toBe(200);

    const mineHidden = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${owner.device_token}` },
    });
    expect(JSON.stringify(mineHidden.json())).not.toContain(parentOnlyLabel);
    expect(
      (mineHidden.json() as { communities: { name: string }[] }).communities.some((c) => c.name === groupTitle),
    ).toBe(true);
  });

  it("is_member reflects only the authenticated player on a shared install", async () => {
    if (skip) {
      return;
    }
    const installId = randomUUID();
    const theoClaim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Theo",
        age_band: "teen",
        device_install_id: installId,
      },
    });
    expect(theoClaim.statusCode).toBe(201);
    const theo = theoClaim.json() as { device_token: string };
    const mia = await addSecondPlayerOnInstall(theo.device_token, installId, "Mia");

    await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${theo.device_token}` },
    });

    const theoList = await app.inject({
      method: "GET",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${theo.device_token}` },
    });
    expect(
      (theoList.json() as { communities: { slug: string; is_member: boolean }[] }).communities.find(
        (c) => c.slug === WOLVES_SLUG,
      )?.is_member,
    ).toBe(true);

    const miaList = await app.inject({
      method: "GET",
      url: "/v1/communities",
      headers: { authorization: `Bearer ${mia.device_token}` },
    });
    expect(
      (miaList.json() as { communities: { slug: string; is_member: boolean }[] }).communities.find(
        (c) => c.slug === WOLVES_SLUG,
      )?.is_member,
    ).toBe(false);
  });

  it("join and leave require device auth (401)", async () => {
    if (skip) {
      return;
    }
    const join = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
    });
    expect(join.statusCode).toBe(401);
    expect((join.json() as { code: string }).code).toBe("unauthorized");

    const leave = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
    });
    expect(leave.statusCode).toBe(401);
    expectNoPrivateIdentityFields(join.json());
    expectNoPrivateIdentityFields(leave.json());
  });

  it("join is idempotent and leave returns not_a_member when already gone", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Join Idempotent ${randomUUID().slice(0, 8)}`);
    const join1 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(join1.statusCode).toBe(200);
    const body1 = join1.json() as { community_id: string; status: string; joined_at: string };
    expect(body1.status).toBe("member");
    expect(body1.joined_at).toBeTruthy();

    const join2 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(join2.statusCode).toBe(200);
    expect((join2.json() as { status: string }).status).toBe("member");

    const leave1 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(leave1.statusCode).toBe(200);
    expect((leave1.json() as { status: string }).status).toBe("left");

    const leave2 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(leave2.statusCode).toBe(200);
    expect((leave2.json() as { status: string }).status).toBe("not_a_member");

    expectNoPrivateIdentityFields(join1.json());
    expectNoPrivateIdentityFields(join2.json());
    expectNoPrivateIdentityFields(leave1.json());
    expectNoPrivateIdentityFields(leave2.json());
  });

  it("excludes opted-out and held-set players in an isolated squad", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const secretName = `Isolation Secret ${randomUUID().slice(0, 8)}`;
    const visible = await claimTeen(secretName);
    await enableLeaderboardForPlayer(pool, visible.player_profile_id, visible.household_id);
    const markerReps = 62_000 + Math.floor(Math.random() * 1000);
    await postPublishedSet(
      visible.device_token,
      visible.player_profile_id,
      isolated.gameClientRef,
      markerReps,
    );

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/communities/${isolated.slug}/join`,
          headers: { authorization: `Bearer ${visible.device_token}` },
        })
      ).statusCode,
    ).toBe(200);

    const optOut = await claimTeen(`Opt Out ${randomUUID().slice(0, 8)}`);
    await enableLeaderboardForPlayer(pool, optOut.player_profile_id, optOut.household_id);
    await postPublishedSet(
      optOut.device_token,
      optOut.player_profile_id,
      isolated.gameClientRef,
      markerReps + 1,
    );
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = false WHERE household_id = $1::uuid`,
      [optOut.household_id],
    );
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${optOut.device_token}` },
    });

    const held = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Held Kid ${randomUUID().slice(0, 8)}`, age_band: "under13" },
    });
    expect(held.statusCode).toBe(201);
    const heldKid = held.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await enableLeaderboardForPlayer(pool, heldKid.player_profile_id, heldKid.household_id);
    const heldSet = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${heldKid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: heldKid.player_profile_id,
        game_id: isolated.gameClientRef,
        total_reps: markerReps + 2,
      },
    });
    expect(heldSet.statusCode).toBe(201);
    expect((heldSet.json() as { status: string }).status).toBe("held_for_parent");
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${heldKid.device_token}` },
    });

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
    });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as {
      community: {
        visible_member_count: number;
        members: { leaderboard_display_name: string }[];
        current_leader: { leaderboard_display_name: string; rep_count: number } | null;
      };
    };
    expect(detailBody.community.visible_member_count).toBe(1);
    expect(detailBody.community.members).toHaveLength(1);
    expect(detailBody.community.members.some((m) => m.leaderboard_display_name === secretName)).toBe(false);
    expect(detailBody.community.current_leader?.rep_count).toBe(markerReps);
    expect(detailBody.community.current_leader?.leaderboard_display_name).toBe(
      detailBody.community.members[0]!.leaderboard_display_name,
    );

    const list = await app.inject({
      method: "GET",
      url: "/v1/communities",
    });
    expect(list.statusCode).toBe(200);
    const listed = (list.json() as { communities: { slug: string; visible_member_count: number }[] }).communities.find(
      (c) => c.slug === isolated.slug,
    );
    // Only the opted-in teen with a published set counts; opt-out and held-set members do not.
    const expectedVisibleOnList = 1;
    expect(listed?.visible_member_count).toBe(expectedVisibleOnList);

    expectNoPrivateIdentityFields(detailBody, secretName);
    expectNoPrivateIdentityFields(list.json(), secretName);
  });

  it("does not replay Idempotency-Key across players or without auth", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const idemKey = `idem-${randomUUID()}`;
    const playerA = await claimTeen(`Idem A ${randomUUID().slice(0, 8)}`);
    const playerB = await claimTeen(`Idem B ${randomUUID().slice(0, 8)}`);

    const joinA = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: {
        authorization: `Bearer ${playerA.device_token}`,
        "idempotency-key": idemKey,
      },
    });
    expect(joinA.statusCode).toBe(200);
    expect(joinA.headers["idempotency-replayed"]).toBeUndefined();

    const noAuth = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { "idempotency-key": idemKey },
    });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.headers["idempotency-replayed"]).toBeUndefined();

    const joinB = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: {
        authorization: `Bearer ${playerB.device_token}`,
        "idempotency-key": idemKey,
      },
    });
    expect(joinB.statusCode).toBe(200);
    expect(joinB.headers["idempotency-replayed"]).toBeUndefined();
    expect((joinB.json() as { status: string }).status).toBe("member");

    const bMember = await pool.query<{ left_at: Date | null }>(
      `SELECT left_at FROM community_memberships
       WHERE community_id = $1::uuid AND player_profile_id = $2::uuid`,
      [isolated.communityId, playerB.player_profile_id],
    );
    expect(bMember.rows[0]?.left_at).toBeNull();

    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/leave`,
      headers: { authorization: `Bearer ${playerA.device_token}`, "idempotency-key": idemKey },
    });
    const joinAgain = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: {
        authorization: `Bearer ${playerA.device_token}`,
        "idempotency-key": idemKey,
      },
    });
    expect(joinAgain.statusCode).toBe(200);
    expect(joinAgain.headers["idempotency-replayed"]).toBeUndefined();
    expect((joinAgain.json() as { status: string }).status).toBe("member");

    const leaveReplay = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/leave`,
      headers: { authorization: `Bearer ${playerA.device_token}`, "idempotency-key": idemKey },
    });
    expect(leaveReplay.statusCode).toBe(200);
    expect(leaveReplay.headers["idempotency-replayed"]).toBeUndefined();
    expect((leaveReplay.json() as { status: string }).status).toBe("left");

    const cachedCommunityRows = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM idempotency_keys
       WHERE route LIKE 'POST /v1/communities/%'`,
    );
    expect(Number(cachedCommunityRows.rows[0]?.count ?? "0")).toBe(0);
  });

  it("keeps leader and member fallback names consistent under probe-zero collision", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const shared = "Bolt5678";
    armTestProbeZeroCollisionForGame(isolated.gameId, shared);
    const teenA = await claimTeen(`Collision A ${randomUUID().slice(0, 6)}`);
    const teenB = await claimTeen(`Collision B ${randomUUID().slice(0, 6)}`);
    const [lowerId, higherId] = [teenA.player_profile_id, teenB.player_profile_id].sort();
    const expectedHigher = deriveEphemeralLeaderboardAlias(higherId, isolated.gameId, 1);

    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy'), ($4::uuid, $2::uuid, $5, 'legacy')`,
      [teenA.player_profile_id, isolated.gameId, "legacy-a", teenB.player_profile_id, "legacy-b"],
    );

    try {
      await enableLeaderboardForPlayer(pool, teenA.player_profile_id, teenA.household_id);
      await enableLeaderboardForPlayer(pool, teenB.player_profile_id, teenB.household_id);
      const leaderReps = 88_000;
      const secondReps = leaderReps - 1;
      const leader =
        teenA.player_profile_id === lowerId
          ? { token: teenA.device_token, id: teenA.player_profile_id }
          : { token: teenB.device_token, id: teenB.player_profile_id };
      const runner =
        teenA.player_profile_id === higherId
          ? { token: teenA.device_token, id: teenA.player_profile_id }
          : { token: teenB.device_token, id: teenB.player_profile_id };

      await postPublishedSet(leader.token, leader.id, isolated.gameClientRef, leaderReps);
      await postPublishedSet(runner.token, runner.id, isolated.gameClientRef, secondReps);
      await app.inject({
        method: "POST",
        url: `/v1/communities/${isolated.slug}/join`,
        headers: { authorization: `Bearer ${teenA.device_token}` },
      });
      await app.inject({
        method: "POST",
        url: `/v1/communities/${isolated.slug}/join`,
        headers: { authorization: `Bearer ${teenB.device_token}` },
      });

      const detail = await app.inject({
        method: "GET",
        url: `/v1/communities/${isolated.slug}`,
      });
      expect(detail.statusCode).toBe(200);
      const body = detail.json() as {
        community: {
          current_leader: { leaderboard_display_name: string; rep_count: number };
          members: { leaderboard_display_name: string }[];
        };
      };
      expect(body.community.current_leader.rep_count).toBe(leaderReps);
      const leaderName = body.community.current_leader.leaderboard_display_name;
      expect(body.community.members.some((m) => m.leaderboard_display_name === leaderName)).toBe(true);
      expect(body.community.members.some((m) => m.leaderboard_display_name === expectedHigher)).toBe(true);
      expect(new Set(body.community.members.map((m) => m.leaderboard_display_name)).size).toBe(2);
    } finally {
      clearTestProbeZeroCollisionForGame(isolated.gameId);
    }
  });

  /**
   * Seeds active visible members, members who left, and a probe-zero alias collision pair
   * so list catalog work scales with batching rather than per-community round trips.
   */
  async function populateCommunityForListQueryGuard(isolated: IsolatedCommunity): Promise<void> {
    const sharedProbe = `ListQ${isolated.gameId.slice(0, 6)}`;
    armTestProbeZeroCollisionForGame(isolated.gameId, sharedProbe);
    const activeA = await claimTeen(`ListQ A ${randomUUID().slice(0, 6)}`);
    const activeB = await claimTeen(`ListQ B ${randomUUID().slice(0, 6)}`);
    const activeC = await claimTeen(`ListQ C ${randomUUID().slice(0, 6)}`);
    const departed = await claimTeen(`ListQ Left ${randomUUID().slice(0, 6)}`);
    const inactiveMember = await claimTeen(`ListQ Raw ${randomUUID().slice(0, 6)}`);
    const players = [activeA, activeB, activeC, departed, inactiveMember];
    for (const p of players) {
      await enableLeaderboardForPlayer(pool, p.player_profile_id, p.household_id);
    }

    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy'), ($4::uuid, $2::uuid, $5, 'legacy')`,
      [activeA.player_profile_id, isolated.gameId, "legacy-list-a", activeB.player_profile_id, "legacy-list-b"],
    );

    const baseReps = 40_000 + Math.floor(Math.random() * 500);
    await postPublishedSet(activeA.device_token, activeA.player_profile_id, isolated.gameClientRef, baseReps + 2);
    await postPublishedSet(activeB.device_token, activeB.player_profile_id, isolated.gameClientRef, baseReps + 1);
    await postPublishedSet(activeC.device_token, activeC.player_profile_id, isolated.gameClientRef, baseReps);
    await postPublishedSet(departed.device_token, departed.player_profile_id, isolated.gameClientRef, baseReps - 1);

    const join = async (token: string) => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/communities/${isolated.slug}/join`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
    };
    await join(activeA.device_token);
    await join(activeB.device_token);
    await join(activeC.device_token);
    await join(departed.device_token);
    await join(inactiveMember.device_token);

    const leaveRes = await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/leave`,
      headers: { authorization: `Bearer ${departed.device_token}` },
    });
    expect(leaveRes.statusCode).toBe(200);

    const [lowerId, higherId] = [activeA.player_profile_id, activeB.player_profile_id].sort();
    expect(deriveEphemeralLeaderboardAlias(lowerId, isolated.gameId, 0)).toBe(sharedProbe);
    expect(deriveEphemeralLeaderboardAlias(higherId, isolated.gameId, 0)).toBe(sharedProbe);
    expect(deriveEphemeralLeaderboardAlias(higherId, isolated.gameId, 1)).not.toBe(sharedProbe);
  }

  type CommunityListRow = {
    slug: string;
    visible_member_count: number;
    current_leader: { leaderboard_display_name: string; rep_count: number } | null;
  };

  function expectPopulatedCommunitiesInList(
    communities: CommunityListRow[],
    slugs: readonly string[],
  ): void {
    for (const slug of slugs) {
      const row = communities.find((c) => c.slug === slug);
      expect(row).toBeDefined();
      expect(row!.visible_member_count).toBe(3);
      expect(row!.current_leader).not.toBeNull();
    }
  }

  it("uses bounded query count for GET /v1/communities as rows grow", async () => {
    if (skip) {
      return;
    }
    const armedGameIds: string[] = [];
    const populatedSlugs: string[] = [];
    try {
      const first = await createIsolatedCommunityWithGame(pool);
      await populateCommunityForListQueryGuard(first);
      armedGameIds.push(first.gameId);
      populatedSlugs.push(first.slug);

      const afterOnePopulated = await countQueriesDuring(async () => {
        const res = await app.inject({ method: "GET", url: "/v1/communities" });
        expect(res.statusCode).toBe(200);
        expectPopulatedCommunitiesInList(
          (res.json() as { communities: CommunityListRow[] }).communities,
          populatedSlugs,
        );
      });

      for (let i = 0; i < 4; i++) {
        const isolated = await createIsolatedCommunityWithGame(pool);
        await populateCommunityForListQueryGuard(isolated);
        armedGameIds.push(isolated.gameId);
        populatedSlugs.push(isolated.slug);
      }
      const afterFivePopulated = await countQueriesDuring(async () => {
        const res = await app.inject({ method: "GET", url: "/v1/communities" });
        expect(res.statusCode).toBe(200);
        expectPopulatedCommunitiesInList(
          (res.json() as { communities: CommunityListRow[] }).communities,
          populatedSlugs,
        );
      });

      expect(afterFivePopulated).toBe(afterOnePopulated);
    } finally {
      for (const gameId of armedGameIds) {
        clearTestProbeZeroCollisionForGame(gameId);
      }
    }
  });

  it("rate-limits squad join when enabled in test", async () => {
    if (skip) {
      return;
    }
    const prevEnable = process.env.ENABLE_RATE_LIMITS_IN_TEST;
    const prevMax = process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX;
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX = "2";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();

    try {
      const player = await claimTeen(`Rate Limited ${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 2; i++) {
        const ok = await limitedApp.inject({
          method: "POST",
          url: `/v1/communities/${WOLVES_SLUG}/join`,
          headers: { authorization: `Bearer ${player.device_token}` },
        });
        expect(ok.statusCode).toBe(200);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: `/v1/communities/${WOLVES_SLUG}/join`,
        headers: { authorization: `Bearer ${player.device_token}` },
      });
      expect(limited.statusCode).toBe(429);
      expect((limited.json() as { code: string }).code).toBe("rate_limited");
    } finally {
      await limitedApp.close();
      if (prevEnable === undefined) {
        delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
      } else {
        process.env.ENABLE_RATE_LIMITS_IN_TEST = prevEnable;
      }
      if (prevMax === undefined) {
        delete process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX;
      } else {
        process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX = prevMax;
      }
      vi.resetModules();
    }
  });
});
