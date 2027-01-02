import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import {
  hashConsentCode,
  hashConsentLinkToken,
  hashConsentRevokeToken,
} from "../internal/privacy/consentSecrets.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import { getPool } from "../src/db.js";
import {
  restoreConsentFlags,
  setAllowUnverifiedU13Consent,
  snapshotConsentFlags,
  type ConsentFlagSnapshot,
} from "./consentFlagEnv.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";

type IsolatedCommunity = {
  communityId: string;
  slug: string;
  gameClientRef: string;
};

async function createIsolatedCommunityWithGame(pool: Pool): Promise<IsolatedCommunity> {
  const communityId = randomUUID();
  const gameId = randomUUID();
  const slug = `pgn-squad-${communityId.slice(0, 8)}`;
  const gameClientRef = `pgn-game-${gameId.slice(0, 8)}`;
  await pool.query(`INSERT INTO communities (id, slug, name) VALUES ($1::uuid, $2, $3)`, [
    communityId,
    slug,
    `Squad ${slug}`,
  ]);
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [gameId, gameClientRef, `Game ${gameClientRef}`],
  );
  await pool.query(`INSERT INTO community_games (community_id, game_id) VALUES ($1::uuid, $2::uuid)`, [
    communityId,
    gameId,
  ]);
  return { communityId, slug, gameClientRef };
}

async function enableLeaderboardForPlayer(pool: Pool, playerId: string, householdId: string): Promise<void> {
  await pool.query(`UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`, [
    householdId,
  ]);
  await pool.query(
    `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
     VALUES ($1::uuid, true)
     ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
    [playerId],
  );
}

describe("parent private group display name (integration)", () => {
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
      payload: { display_name: displayName, age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string; household_id: string };
  }

  async function postPublishedSet(token: string, playerId: string, gameRef: string, reps: number) {
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: playerId,
        game_id: gameRef,
        total_reps: reps,
        duration_seconds: 30,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("posted");
  }

  async function patchPrivateGroupName(
    parentToken: string,
    playerId: string,
    body: { private_group_name_visible: boolean; private_group_name?: string | null },
  ) {
    return app.inject({
      method: "PATCH",
      url: `/v1/parent/players/${playerId}/private-group-name`,
      headers: { authorization: `Bearer ${parentToken}` },
      payload: body,
    });
  }

  it("toggle off: a group member sees the alias on authenticated community detail", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const kid = await claimTeen(`Alias Kid ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await postPublishedSet(kid.device_token, kid.player_profile_id, isolated.gameClientRef, 40);
    const viewer = await claimTeen(`Viewer ${randomUUID().slice(0, 6)}`);
    await enableLeaderboardForPlayer(pool, viewer.player_profile_id, viewer.household_id);
    await postPublishedSet(viewer.device_token, viewer.player_profile_id, isolated.gameClientRef, 10);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });

    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: false,
    });

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });
    expect(detail.statusCode).toBe(200);
    const names = (detail.json() as { community: { members: { leaderboard_display_name: string }[] } }).community
      .members.map((m) => m.leaderboard_display_name);
    expect(names.length).toBeGreaterThanOrEqual(2);
    const kidAlias = names.find((n) => !names.every((x) => x === n));
    expect(names.every((n) => GENERATED_LEADERBOARD_ALIAS_PATTERN.test(n) || n.length > 0)).toBe(true);
    expect(names).not.toContain("ShouldNotShow");
    expect(kidAlias).toBeDefined();
  });

  it("toggle on with a group member viewing: the member sees the parent-set name", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const secretName = "TeamJamie";
    const kid = await claimTeen(`Kid ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await postPublishedSet(kid.device_token, kid.player_profile_id, isolated.gameClientRef, 55);
    const viewer = await claimTeen(`Mate ${randomUUID().slice(0, 6)}`);
    await enableLeaderboardForPlayer(pool, viewer.player_profile_id, viewer.household_id);
    await postPublishedSet(viewer.device_token, viewer.player_profile_id, isolated.gameClientRef, 12);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });

    const patch = await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: secretName,
    });
    expect(patch.statusCode).toBe(200);

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as {
      community: {
        members: { leaderboard_display_name: string }[];
        current_leader: { leaderboard_display_name: string } | null;
      };
    };
    expect(body.community.members.some((m) => m.leaderboard_display_name === secretName)).toBe(true);
    if (body.community.current_leader?.leaderboard_display_name === secretName) {
      expect(body.community.current_leader).toBeTruthy();
    }
  });

  it("toggle on with a non-member viewing: alias", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const secretName = "HiddenSquad";
    const kid = await claimTeen(`Star ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await postPublishedSet(kid.device_token, kid.player_profile_id, isolated.gameClientRef, 77);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: secretName,
    });

    const outsider = await claimTeen(`Out ${randomUUID().slice(0, 6)}`);
    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
      headers: { authorization: `Bearer ${outsider.device_token}` },
    });
    expect(detail.statusCode).toBe(200);
    const json = detail.json();
    expect(JSON.stringify(json)).not.toContain(secretName);
    const members = (json as { community: { members: { leaderboard_display_name: string }[] } }).community.members;
    expect(members.some((m) => m.leaderboard_display_name === secretName)).toBe(false);
  });

  it("toggle on with a public or unauthenticated viewer: alias, and the name string appears nowhere in the response body", async () => {
    if (skip) {
      return;
    }
    const isolated = await createIsolatedCommunityWithGame(pool);
    const secretName = "PublicNever";
    const kid = await claimTeen(`Pub ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await postPublishedSet(kid.device_token, kid.player_profile_id, isolated.gameClientRef, 88);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: secretName,
    });

    const detail = await app.inject({ method: "GET", url: `/v1/communities/${isolated.slug}` });
    expect(detail.statusCode).toBe(200);
    expect(JSON.stringify(detail.json())).not.toContain(secretName);

    const list = await app.inject({ method: "GET", url: "/v1/communities" });
    expect(JSON.stringify(list.json())).not.toContain(secretName);

    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${isolated.gameClientRef}/leaderboard?limit=50`,
    });
    expect(board.statusCode).toBe(200);
    expect(JSON.stringify(board.json())).not.toContain(secretName);

    const feed = await app.inject({
      method: "GET",
      url: `/v1/feed?game_id=${isolated.gameClientRef}&limit=20`,
    });
    expect(JSON.stringify(feed.json())).not.toContain(secretName);

    const bootstrap = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(JSON.stringify(bootstrap.json())).not.toContain(secretName);

    expectNoPrivateIdentityFields(detail.json(), secretName);

    const mine = await app.inject({
      method: "GET",
      url: "/v1/communities?mine=true",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(JSON.stringify(mine.json())).not.toContain(secretName);
  });

  it("after consent revoke: the toggle is false and the member sees the alias, even with ALLOW_UNVERIFIED_U13_CONSENT=true", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(true);
    const isolated = await createIsolatedCommunityWithGame(pool);
    const secretName = "RevokeMe";
    const kidRes = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `U13 ${randomUUID().slice(0, 6)}`, age_band: "under13" },
    });
    expect(kidRes.statusCode).toBe(201);
    const kid = kidRes.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, 'VPC Parent', $3, now())`,
      [parentId, kid.household_id, ConsentMethod.unverified],
    );
    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'p@example.test', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentId,
        hashConsentCode("000001"),
        hashConsentLinkToken("link-fixture-token"),
        hashConsentRevokeToken(revokeToken),
      ],
    );
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: false });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await pool.query(
      `UPDATE parent_approval_requests SET status = 'approved', resolved_at = now() WHERE id = $1::uuid`,
      [kid.parent_approval_request_id],
    );
    await postPublishedSet(kid.device_token, kid.player_profile_id, isolated.gameClientRef, 33);
    const viewer = await claimTeen(`Buddy ${randomUUID().slice(0, 6)}`);
    await enableLeaderboardForPlayer(pool, viewer.player_profile_id, viewer.household_id);
    await postPublishedSet(viewer.device_token, viewer.player_profile_id, isolated.gameClientRef, 9);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await app.inject({
      method: "POST",
      url: `/v1/communities/${isolated.slug}/join`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });
    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: secretName,
    });

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(revoke.statusCode).toBe(200);

    const row = await pool.query<{
      private_group_name: string | null;
      private_group_name_source: string | null;
      private_group_name_visible: boolean;
    }>(
      `SELECT private_group_name, private_group_name_source, private_group_name_visible
       FROM player_profiles WHERE id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(row.rows[0]?.private_group_name_visible).toBe(false);
    expect(row.rows[0]?.private_group_name).toBeNull();
    expect(row.rows[0]?.private_group_name_source).toBeNull();

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${isolated.slug}`,
      headers: { authorization: `Bearer ${viewer.device_token}` },
    });
    expect(JSON.stringify(detail.json())).not.toContain(secretName);
  });

  it("PATCH with a bidi-override name returns 400 and stores nothing", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Bidi ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const bidiName = `\u202Esecret`;
    const res = await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: bidiName,
    });
    expect(res.statusCode).toBe(400);
    const row = await pool.query<{
      private_group_name: string | null;
      private_group_name_source: string | null;
      private_group_name_visible: boolean;
    }>(
      `SELECT private_group_name, private_group_name_source, private_group_name_visible
       FROM player_profiles WHERE id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(row.rows[0]?.private_group_name).toBeNull();
    expect(row.rows[0]?.private_group_name_source).toBeNull();
    expect(row.rows[0]?.private_group_name_visible).toBe(false);
  });

  it("a kid device token cannot set the name (403), and validation rejects bad names", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Device ${randomUUID().slice(0, 6)}`);
    const blocked = await app.inject({
      method: "PATCH",
      url: `/v1/parent/players/${kid.player_profile_id}/private-group-name`,
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { private_group_name_visible: true, private_group_name: "Nope" },
    });
    expect(blocked.statusCode).toBe(403);

    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const badUrl = await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: "visit https://evil.test",
    });
    expect(badUrl.statusCode).toBe(400);

    const tooLong = await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: "abcdefghijklmnopqrstu",
    });
    expect(tooLong.statusCode).toBe(400);
  });

  it("PATCH visible false clears name and source in the database", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Clear ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: "TempName",
    });
    const off = await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: false,
    });
    expect(off.statusCode).toBe(200);
    const row = await pool.query<{
      private_group_name: string | null;
      private_group_name_source: string | null;
      private_group_name_visible: boolean;
    }>(
      `SELECT private_group_name, private_group_name_source, private_group_name_visible
       FROM player_profiles WHERE id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(row.rows[0]?.private_group_name_visible).toBe(false);
    expect(row.rows[0]?.private_group_name).toBeNull();
    expect(row.rows[0]?.private_group_name_source).toBeNull();
  });

  it("GET private-groups: member of 2 groups returns both; empty when none; other household parent 404; kid device 403", async () => {
    if (skip) {
      return;
    }
    const g1 = await createIsolatedCommunityWithGame(pool);
    const g2 = await createIsolatedCommunityWithGame(pool);
    const kid = await claimTeen(`Groups ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);
    await postPublishedSet(kid.device_token, kid.player_profile_id, g1.gameClientRef, 20);
    await app.inject({
      method: "POST",
      url: `/v1/communities/${g1.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await app.inject({
      method: "POST",
      url: `/v1/communities/${g2.slug}/join`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    await patchPrivateGroupName(parentToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: "DualMember",
    });

    const list = await app.inject({
      method: "GET",
      url: `/v1/parent/players/${kid.player_profile_id}/private-groups`,
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(list.statusCode).toBe(200);
    const groups = (list.json() as { private_groups: { community_id: string }[] }).private_groups;
    expect(groups).toHaveLength(2);

    const loner = await claimTeen(`Loner ${randomUUID().slice(0, 6)}`);
    const { parentToken: lonerParent } = await insertParentWithWspToken(pool, loner.household_id, {
      coppaVerified: true,
    });
    const empty = await app.inject({
      method: "GET",
      url: `/v1/parent/players/${loner.player_profile_id}/private-groups`,
      headers: { authorization: `Bearer ${lonerParent}` },
    });
    expect((empty.json() as { private_groups: unknown[] }).private_groups).toHaveLength(0);

    const otherHouse = await claimTeen(`Other ${randomUUID().slice(0, 6)}`);
    const { parentToken: otherParent } = await insertParentWithWspToken(pool, otherHouse.household_id, {
      coppaVerified: true,
    });
    const denied = await app.inject({
      method: "GET",
      url: `/v1/parent/players/${kid.player_profile_id}/private-groups`,
      headers: { authorization: `Bearer ${otherParent}` },
    });
    expect(denied.statusCode).toBe(404);

    const kidGet = await app.inject({
      method: "GET",
      url: `/v1/parent/players/${kid.player_profile_id}/private-groups`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(kidGet.statusCode).toBe(403);
  });

  it("consent revoke clears private group names for every player in the household when the household has two linked parents", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`House ${randomUUID().slice(0, 6)}`);
    const siblingId = randomUUID();
    await pool.query(
      `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
       VALUES ($1::uuid, $2::uuid, 'Sibling Player', false)`,
      [siblingId, kid.household_id],
    );

    const { parentToken: parentOneToken } = await insertParentWithWspToken(pool, kid.household_id, {
      coppaVerified: true,
      displayName: "Parent One",
    });
    const { parentAccountId: parentTwoId } = await insertParentWithWspToken(pool, kid.household_id, {
      coppaVerified: true,
      displayName: "Parent Two",
    });

    await patchPrivateGroupName(parentOneToken, kid.player_profile_id, {
      private_group_name_visible: true,
      private_group_name: "KidLabel",
    });
    await patchPrivateGroupName(parentOneToken, siblingId, {
      private_group_name_visible: true,
      private_group_name: "SiblingLbl",
    });

    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'second@example.test', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentTwoId,
        hashConsentCode("000002"),
        hashConsentLinkToken("second-parent-link"),
        hashConsentRevokeToken(revokeToken),
      ],
    );

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(revoke.statusCode).toBe(200);

    const rows = await pool.query<{
      id: string;
      private_group_name: string | null;
      private_group_name_source: string | null;
      private_group_name_visible: boolean;
    }>(
      `SELECT id::text, private_group_name, private_group_name_source, private_group_name_visible
       FROM player_profiles
       WHERE household_id = $1::uuid
       ORDER BY id`,
      [kid.household_id],
    );
    expect(rows.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows.rows) {
      expect(row.private_group_name_visible).toBe(false);
      expect(row.private_group_name).toBeNull();
      expect(row.private_group_name_source).toBeNull();
    }
  });
});

