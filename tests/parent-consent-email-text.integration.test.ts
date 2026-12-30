import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { sendDueConsentFollowups } from "../internal/privacy/consentFollowupJob.js";
import {
  getTestConsentMessageSender,
  resetTestConsentMessageSenderForTests,
} from "../internal/privacy/consentMessageSender.js";
import { hashConsentCode } from "../internal/privacy/consentSecrets.js";
import {
  UNDER13_BOOTSTRAP_LEADER_KEYS,
  UNDER13_COMMUNITY_LEADER_KEYS,
  UNDER13_COMMUNITY_MEMBER_KEYS,
  UNDER13_FEED_ITEM_KEYS,
  UNDER13_FEED_SET_KEYS,
  UNDER13_LEADERBOARD_ENTRY_KEYS,
  UNDER13_PUBLIC_INVITE_KEYS,
  assertExactObjectKeys,
} from "../internal/privacy/under13PublicProjection.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import { getPool } from "../src/db.js";
import { resetConsentMessageSenderForTests } from "../src/parent/consentSender.js";
import { resetParentConsentRateLimitBucketsForTest } from "../src/middleware/parentConsentRateLimit.js";
import {
  restoreConsentFlags,
  setAllowUnverifiedU13Consent,
  snapshotConsentFlags,
  type ConsentFlagSnapshot,
} from "./consentFlagEnv.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";

const SEED_GAME = "game-team-wed";
const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";

type ConsentEnvSnapshot = {
  flags: ConsentFlagSnapshot;
  sender: string | undefined;
  followupDelay: string | undefined;
};

describe("parent email-plus / text-plus consent (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;
  let envSnap: ConsentEnvSnapshot;

  beforeAll(async () => {
    envSnap = {
      flags: snapshotConsentFlags(),
      sender: process.env.CONSENT_MESSAGE_SENDER,
      followupDelay: process.env.CONSENT_FOLLOWUP_DELAY,
    };
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  afterEach(() => {
    restoreConsentFlags(envSnap.flags);
    resetConsentMessageSenderForTests();
    resetTestConsentMessageSenderForTests();
    resetParentConsentRateLimitBucketsForTest();
    if (envSnap.sender === undefined) {
      delete process.env.CONSENT_MESSAGE_SENDER;
    } else {
      process.env.CONSENT_MESSAGE_SENDER = envSnap.sender;
    }
    if (envSnap.followupDelay === undefined) {
      delete process.env.CONSENT_FOLLOWUP_DELAY;
    } else {
      process.env.CONSENT_FOLLOWUP_DELAY = envSnap.followupDelay;
    }
  });

  afterAll(async () => {
    restoreConsentFlags(envSnap.flags);
    await app.close();
  });

  function enableMemorySender(): void {
    process.env.CONSENT_MESSAGE_SENDER = "memory";
    resetConsentMessageSenderForTests();
    resetTestConsentMessageSenderForTests();
    getTestConsentMessageSender().clear();
  }

  async function claimUnder13(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "under13" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
    };
  }

  async function claimTeen(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; household_id: string; device_token: string };
  }

  async function enablePublicVisibility(householdId: string, playerId: string) {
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
      [playerId],
    );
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

  async function expectUnder13MarkerAbsentFromPublicSurfaces(
    markerReps: number,
    publicAlias: string,
    inviteCode?: string,
  ): Promise<void> {
    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    expect(
      (board.json() as { entries: { best_total_reps: number }[] }).entries.some(
        (e) => e.best_total_reps === markerReps,
      ),
    ).toBe(false);

    const feed = await app.inject({ method: "GET", url: `/v1/feed?game_id=${SEED_GAME}&limit=20` });
    expect(
      (feed.json() as { items: { set: { rep_count: number } }[] }).items.some(
        (item) => item.set?.rep_count === markerReps,
      ),
    ).toBe(false);

    const communities = await app.inject({ method: "GET", url: "/v1/communities" });
    const communityBody = communities.json() as {
      communities: {
        members?: { leaderboard_display_name: string }[];
        current_leader?: { leaderboard_display_name: string; rep_count: number } | null;
      }[];
    };
    for (const community of communityBody.communities) {
      expect(
        community.members?.some((m) => m.leaderboard_display_name === publicAlias) ?? false,
      ).toBe(false);
      if (community.current_leader?.leaderboard_display_name === publicAlias) {
        expect(community.current_leader.rep_count).not.toBe(markerReps);
      }
    }

    const bootstrap = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    const game = (bootstrap.json() as { catalog: { games: { current_leader?: { rep_count: number; leaderboard_display_name: string } | null }[] } })
      .catalog.games.find((g) => (g as { client_game_id?: string }).client_game_id === SEED_GAME);
    expect(game?.current_leader?.rep_count).not.toBe(markerReps);
    expect(game?.current_leader?.leaderboard_display_name).not.toBe(publicAlias);

    if (inviteCode) {
      const publicInvite = await app.inject({ method: "GET", url: `/v1/invites/resolve/${inviteCode}` });
      expect(publicInvite.statusCode).toBe(200);
      const inviteJson = (publicInvite.json() as { invite: { inviter_name: string | null } }).invite;
      expect(inviteJson.inviter_name).toBeNull();
    }
  }

  async function confirmEmailPlus(
    parentToken: string,
    email = "parent@example.com",
  ): Promise<{ consent_method: string }> {
    const start = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: {
        channel: "email",
        destination: email,
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    expect(start.statusCode).toBe(201);
    const sender = getTestConsentMessageSender();
    const last = sender.consentRequests.at(-1);
    expect(last?.code).toBeTruthy();
    const confirm = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { code: last!.code },
    });
    expect(confirm.statusCode).toBe(200);
    return confirm.json() as { consent_method: string };
  }

  it("under-13 publishes only after confirmed parent consent", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const markerReps = 71_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Consent Gate Kid");
    await enablePublicVisibility(kid.household_id, kid.player_profile_id);
    await postSet(kid.device_token, kid.player_profile_id, markerReps);

    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);

    const beforeConsentBoard = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    expect(
      (beforeConsentBoard.json() as { entries: { best_total_reps: number }[] }).entries.some(
        (e) => e.best_total_reps === markerReps,
      ),
    ).toBe(false);

    const start = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "parent.pending@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    expect(start.statusCode).toBe(201);
    const pendingCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;

    const expired = await pool.query(
      `UPDATE parent_consent_requests SET expires_at = now() - interval '1 minute'
       WHERE code_hash = $1`,
      [hashConsentCode(pendingCode)],
    );
    expect(expired.rowCount).toBe(1);

    const start2 = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "parent.live@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    expect(start2.statusCode).toBe(201);
    const liveCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;

    const confirmed = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: liveCode },
    });
    expect(confirmed.statusCode).toBe(200);
    expect((confirmed.json() as { consent_method: string }).consent_method).toBe(ConsentMethod.emailPlus);

    const approveAfter = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parent_token}` },
    });
    expect(approveAfter.statusCode).toBe(200);
    expect((approveAfter.json() as { sets_published: boolean }).sets_published).toBe(true);

    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    const entries = (board.json() as { entries: { best_total_reps: number }[] }).entries;
    expect(entries.some((e) => e.best_total_reps === markerReps)).toBe(true);

    await sendDueConsentFollowups(pool, getTestConsentMessageSender(), new Date(Date.now() + 86_400_000));
    const revokeToken = getTestConsentMessageSender().followups.at(-1)?.revokeToken;
    expect(revokeToken).toBeTruthy();

    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    const boardAfterRevoke = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    const entriesAfter = (boardAfterRevoke.json() as { entries: { best_total_reps: number }[] }).entries;
    expect(entriesAfter.some((e) => e.best_total_reps === markerReps)).toBe(false);

  });

  it("under-13 public payload contains only alias and stats", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const secretName = `SecretKid_${randomUUID().slice(0, 8)}`;
    const markerReps = 72_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13(secretName);
    await enablePublicVisibility(kid.household_id, kid.player_profile_id);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       SELECT $1::uuid, g.id, $3, 'legacy'
       FROM games g WHERE g.client_game_id = $2 OR g.slug = $2
       ON CONFLICT (player_profile_id, game_id) DO UPDATE SET display_name = EXCLUDED.display_name, source = 'legacy'`,
      [kid.player_profile_id, SEED_GAME, secretName],
    );
    await postSet(kid.device_token, kid.player_profile_id, markerReps);
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    await confirmEmailPlus(parent_token);
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parent_token}` },
    });

    const teenReps = 73_000 + Math.floor(Math.random() * 500);
    const teen = await claimTeen("TeenLeaderboardName");
    await enablePublicVisibility(teen.household_id, teen.player_profile_id);
    await postSet(teen.device_token, teen.player_profile_id, teenReps);

    const leaderboard = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=50`,
    });
    const kidRow = (leaderboard.json() as { entries: Record<string, unknown>[] }).entries.find(
      (e) => e.best_total_reps === markerReps,
    );
    expect(kidRow).toBeDefined();
    assertExactObjectKeys(kidRow as Record<string, unknown>, UNDER13_LEADERBOARD_ENTRY_KEYS);
    expect(GENERATED_LEADERBOARD_ALIAS_PATTERN.test(String(kidRow?.leaderboard_display_name))).toBe(true);
    expect(String(kidRow?.leaderboard_display_name)).not.toBe(secretName);
    expectNoPrivateIdentityFields(leaderboard.json(), secretName);

    const teenRow = (leaderboard.json() as { entries: Record<string, unknown>[] }).entries.find(
      (e) => e.best_total_reps === teenReps,
    );
    expect(teenRow).toBeDefined();

    const feed = await app.inject({ method: "GET", url: `/v1/feed?game_id=${SEED_GAME}&limit=20` });
    const feedKid = (feed.json() as { items: Record<string, unknown>[] }).items.find(
      (item) => (item.set as { rep_count: number })?.rep_count === markerReps,
    );
    expect(feedKid).toBeDefined();
    assertExactObjectKeys(feedKid as Record<string, unknown>, UNDER13_FEED_ITEM_KEYS);
    assertExactObjectKeys((feedKid as { set: Record<string, unknown> }).set, UNDER13_FEED_SET_KEYS);
    expect(GENERATED_LEADERBOARD_ALIAS_PATTERN.test(String(feedKid?.leaderboard_display_name))).toBe(true);

    const communities = await app.inject({ method: "GET", url: "/v1/communities" });
    const communityBody = communities.json() as {
      communities: { members?: Record<string, unknown>[]; current_leader?: Record<string, unknown> | null }[];
    };
    const withKid = communityBody.communities.find((c) =>
      (c.members ?? []).some((m) => GENERATED_LEADERBOARD_ALIAS_PATTERN.test(String(m.leaderboard_display_name))),
    );
    if (withKid?.members?.length) {
      const member = withKid.members[0]!;
      assertExactObjectKeys(member, UNDER13_COMMUNITY_MEMBER_KEYS);
    }
    if (withKid?.current_leader) {
      assertExactObjectKeys(withKid.current_leader, UNDER13_COMMUNITY_LEADER_KEYS);
    }

    const bootstrap = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    const game = (bootstrap.json() as { catalog: { games: { current_leader?: Record<string, unknown> | null }[] } })
      .catalog.games.find((g) => (g as { client_game_id?: string }).client_game_id === SEED_GAME);
    if (game?.current_leader) {
      assertExactObjectKeys(game.current_leader, UNDER13_BOOTSTRAP_LEADER_KEYS);
    }

    const inviteRes = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { game_id: SEED_GAME, community_id: WOLVES_COMMUNITY_ID },
    });
    expect(inviteRes.statusCode).toBe(201);
    const code = (inviteRes.json() as { invite: { code: string } }).invite.code;
    const publicInvite = await app.inject({ method: "GET", url: `/v1/invites/resolve/${code}` });
    expect(publicInvite.statusCode).toBe(200);
    const inviteJson = (publicInvite.json() as { invite: Record<string, unknown> }).invite;
    assertExactObjectKeys(inviteJson, UNDER13_PUBLIC_INVITE_KEYS);
    expect(String(inviteJson.inviter_name)).not.toBe(secretName);
    if (inviteJson.inviter_name) {
      expect(GENERATED_LEADERBOARD_ALIAS_PATTERN.test(String(inviteJson.inviter_name))).toBe(true);
    }
  });

  it("rejects adult_signal other than 18+ with 422", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const kid = await claimUnder13("Adult Signal");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    const res = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "p@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "13-15" },
      },
    });
    expect(res.statusCode).toBe(422);
  });

  it("consent code is single-use and new start revokes prior pending", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const kid = await claimUnder13("Code Rules");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "sms",
        destination: "+15551234567",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    const firstCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "sms",
        destination: "+15559876543",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    const staleConfirm = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: firstCode },
    });
    expect(staleConfirm.statusCode).toBe(401);
    const secondCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;
    const ok = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: secondCode },
    });
    expect(ok.statusCode).toBe(200);
    const replay = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: secondCode },
    });
    expect(replay.statusCode).toBe(409);
  });

  it("sends follow-up exactly once after delay", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    process.env.CONSENT_FOLLOWUP_DELAY = "1";
    const kid = await claimUnder13("Followup");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "follow@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    const code = getTestConsentMessageSender().consentRequests.at(-1)!.code;
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code },
    });
    const sender = getTestConsentMessageSender();
    expect(sender.followups).toHaveLength(0);
    const dueAt = new Date(Date.now() + 60_000);
    expect(await sendDueConsentFollowups(pool, sender, dueAt)).toBe(1);
    expect(sender.followups).toHaveLength(1);
    expect(await sendDueConsentFollowups(pool, sender, dueAt)).toBe(0);
  });

  it("revoke token is idempotent", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const kid = await claimUnder13("Revoke");
    const { parentToken: parent_token, parentAccountId } = await insertParentWithWspToken(pool, kid.household_id);
    await confirmEmailPlus(parent_token);
    await sendDueConsentFollowups(pool, getTestConsentMessageSender(), new Date(Date.now() + 86_400_000));
    const revokeToken = getTestConsentMessageSender().followups.at(-1)?.revokeToken;
    expect(revokeToken).toBeTruthy();
    const first = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(second.statusCode).toBe(200);
    const method = await pool.query<{ consent_method: string }>(
      `SELECT consent_method FROM parent_accounts WHERE id = $1::uuid LIMIT 1`,
      [parentAccountId],
    );
    expect(method.rows[0]?.consent_method).toBe(ConsentMethod.revoked);
  });

  it("with ALLOW_UNVERIFIED_U13_CONSENT on, consent revoke still blocks under-13 publish and public surfaces", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    enableMemorySender();
    const markerReps = 74_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Revoke Flag On");
    await enablePublicVisibility(kid.household_id, kid.player_profile_id);
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    await confirmEmailPlus(parent_token);
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parent_token}` },
    });
    await postSet(kid.device_token, kid.player_profile_id, markerReps);

    const boardBefore = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    const kidRow = (boardBefore.json() as { entries: { best_total_reps: number; leaderboard_display_name: string }[] }).entries.find(
      (e) => e.best_total_reps === markerReps,
    );
    expect(kidRow).toBeDefined();
    const publicAlias = String(kidRow!.leaderboard_display_name);

    const inviteRes = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: { game_id: SEED_GAME, community_id: WOLVES_COMMUNITY_ID },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteCode = (inviteRes.json() as { invite: { code: string } }).invite.code;

    await sendDueConsentFollowups(pool, getTestConsentMessageSender(), new Date(Date.now() + 86_400_000));
    const revokeToken = getTestConsentMessageSender().followups.at(-1)?.revokeToken;
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });

    await expectUnder13MarkerAbsentFromPublicSurfaces(markerReps, publicAlias, inviteCode);
  });

  it("parent credential revoke does not change household consent_method", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const markerReps = 75_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Cred Revoke Consent");
    await enablePublicVisibility(kid.household_id, kid.player_profile_id);
    const { parentToken: parent_token, parentAccountId } = await insertParentWithWspToken(
      pool,
      kid.household_id,
    );
    await confirmEmailPlus(parent_token);
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${parent_token}` },
    });
    await postSet(kid.device_token, kid.player_profile_id, markerReps);

    const revokeCred = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${parent_token}` },
    });
    expect(revokeCred.statusCode).toBe(204);

    const method = await pool.query<{ consent_method: string }>(
      `SELECT consent_method FROM parent_accounts WHERE id = $1::uuid LIMIT 1`,
      [parentAccountId],
    );
    expect(method.rows[0]?.consent_method).toBe(ConsentMethod.emailPlus);

    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME}/leaderboard?limit=100`,
    });
    expect(
      (board.json() as { entries: { best_total_reps: number }[] }).entries.some(
        (e) => e.best_total_reps === markerReps,
      ),
    ).toBe(true);
  });

  it("locks out pending consent after five wrong confirm codes", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    const kid = await claimUnder13("Confirm Lockout");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "lock@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    const goodCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;

    const expectedAttemptsRemaining = [4, 3, 2, 1];
    for (let i = 0; i < 4; i += 1) {
      const bad = await app.inject({
        method: "POST",
        url: "/v1/parent/consent/confirm",
        headers: { authorization: `Bearer ${parent_token}` },
        payload: { code: "000000" },
      });
      expect(bad.statusCode).toBe(401);
      const body = bad.json() as { code: string; message: string; attempts_remaining?: number };
      expect(body.code).toBe("unauthorized");
      expect(body.message).toBe("Invalid or expired consent request");
      expect(body.attempts_remaining).toBe(expectedAttemptsRemaining[i]);
    }

    const fifth = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: "000000" },
    });
    expect(fifth.statusCode).toBe(403);
    expect((fifth.json() as { code: string }).code).toBe("consent_confirm_exhausted");

    const staleGood = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: goodCode },
    });
    expect(staleGood.statusCode).toBe(401);
    const staleBody = staleGood.json() as { attempts_remaining?: number };
    expect(staleBody.attempts_remaining).toBeUndefined();

    const restart = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "lock@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    expect(restart.statusCode).toBe(201);
    const freshCode = getTestConsentMessageSender().consentRequests.at(-1)!.code;
    const ok = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/confirm",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: { code: freshCode },
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { consent_method: string }).consent_method).toBe(ConsentMethod.emailPlus);
  });

  it("re-consent after VPC revoke requires a fresh email_plus confirmation", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    enableMemorySender();
    const kid = await claimUnder13("Reconsent After Revoke");
    const { parentToken: parent_token, parentAccountId } = await insertParentWithWspToken(
      pool,
      kid.household_id,
    );
    await confirmEmailPlus(parent_token);
    await sendDueConsentFollowups(pool, getTestConsentMessageSender(), new Date(Date.now() + 86_400_000));
    const revokeToken = getTestConsentMessageSender().followups.at(-1)?.revokeToken;
    await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });

    const revokedRow = await pool.query<{ consent_method: string }>(
      `SELECT consent_method FROM parent_accounts WHERE id = $1::uuid`,
      [parentAccountId],
    );
    expect(revokedRow.rows[0]?.consent_method).toBe(ConsentMethod.revoked);

    await confirmEmailPlus(parent_token, "fresh-parent@example.com");
    const restored = await pool.query<{ consent_method: string; consent_revoked_at: Date | null }>(
      `SELECT consent_method, consent_revoked_at FROM parent_accounts WHERE id = $1::uuid`,
      [parentAccountId],
    );
    expect(restored.rows[0]?.consent_method).toBe(ConsentMethod.emailPlus);
    expect(restored.rows[0]?.consent_revoked_at).toBeNull();
  });

  it("disabled sender returns 503 on consent start", async () => {
    if (skip) return;
    delete process.env.CONSENT_MESSAGE_SENDER;
    resetConsentMessageSenderForTests();
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13("Disabled Sender");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    const res = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: {
        channel: "email",
        destination: "x@example.com",
        adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
      },
    });
    expect(res.statusCode).toBe(503);
    expect((res.json() as { code: string }).code).toBe("consent_delivery_unavailable");
  });

  it("rate limits consent start per parent", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    enableMemorySender();
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX = "2";
    const kid = await claimUnder13("Rate Limit");
    const { parentToken: parent_token } = await insertParentWithWspToken(pool, kid.household_id);
    const body = {
      channel: "email",
      destination: "rate@example.com",
      adult_signal: { source: "apple_declared_age_range", age_range: "18+" },
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/parent/consent/start",
          headers: { authorization: `Bearer ${parent_token}` },
          payload: body,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/parent/consent/start",
          headers: { authorization: `Bearer ${parent_token}` },
          payload: body,
        })
      ).statusCode,
    ).toBe(201);
    const limited = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/start",
      headers: { authorization: `Bearer ${parent_token}` },
      payload: body,
    });
    expect(limited.statusCode).toBe(429);
    const retryAfter = limited.headers["retry-after"];
    expect(retryAfter).toBeDefined();
    const retrySeconds = Number(retryAfter);
    expect(Number.isInteger(retrySeconds)).toBe(true);
    expect(retrySeconds).toBeGreaterThanOrEqual(1);
    expect(retrySeconds).toBeLessThanOrEqual(60);
    delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
    delete process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX;
  });
});
