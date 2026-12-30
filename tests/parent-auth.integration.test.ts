import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { ConsentMethod, isCoppaVerifiedConsent } from "../internal/privacy/parentConsent.js";
import { getPool } from "../src/db.js";
import {
  restoreConsentFlags,
  setAllowUnverifiedU13Consent,
  snapshotConsentFlags,
  type ConsentFlagSnapshot,
} from "./consentFlagEnv.js";
import { insertParentAccountFixture } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

async function enablePublicVisibility(pool: Pool, playerId: string, householdId: string): Promise<void> {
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

describe("parent link, session, consent gate (integration)", () => {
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

  async function claimUnder13(displayName: string, ageSource?: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: displayName,
        age_band: "under13",
        ...(ageSource !== undefined ? { age_source: ageSource } : {}),
      },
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

  async function postSet(
    token: string,
    playerId: string,
    gameId: string,
    reps: number,
    clientSetId = randomUUID(),
  ) {
    return app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: playerId,
        game_id: gameId,
        total_reps: reps,
        duration_seconds: 30,
      },
    });
  }

  async function selfLinkParent(deviceToken: string, codeFromBody?: string) {
    const link = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(link.statusCode).toBe(201);
    const { code } = link.json() as { code: string };
    const session = await app.inject({
      method: "POST",
      url: "/v1/parent/session",
      payload: { code: codeFromBody ?? code },
    });
    return session;
  }

  async function markerAbsentOnLeaderboard(gameId: string, markerReps: number): Promise<void> {
    const res = await app.inject({ method: "GET", url: `/v1/games/${gameId}/leaderboard?limit=100` });
    expect(res.statusCode).toBe(200);
    const entries = (res.json() as { entries: { best_total_reps: number }[] }).entries;
    expect(entries.some((e) => e.best_total_reps === markerReps)).toBe(false);
  }

  async function markerPresentOnLeaderboard(gameId: string, markerReps: number): Promise<void> {
    const res = await app.inject({ method: "GET", url: `/v1/games/${gameId}/leaderboard?limit=100` });
    expect(res.statusCode).toBe(200);
    const entries = (res.json() as { entries: { best_total_reps: number }[] }).entries;
    expect(entries.some((e) => e.best_total_reps === markerReps)).toBe(true);
  }

  it("stores omitted age_source as self_declared and rejects invalid values", async () => {
    if (skip) return;
    const kid = await claimUnder13("Age Source Default");
    const row = await pool.query<{ age_source: string }>(
      `SELECT age_source FROM player_profiles WHERE id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(row.rows[0]?.age_source).toBe("self_declared");

    const bad = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Bad Source", age_band: "teen", age_source: "not_a_source" },
    });
    expect(bad.statusCode).toBe(400);

    const apple = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Apple Source Kid", age_band: "teen", age_source: "apple_declared" },
    });
    expect(apple.statusCode).toBe(201);
    const appleId = (apple.json() as { player_profile_id: string }).player_profile_id;
    const appleRow = await pool.query(`SELECT age_source FROM player_profiles WHERE id = $1::uuid`, [appleId]);
    expect(appleRow.rows[0]?.age_source).toBe("apple_declared");
  });

  it("unverified under-13 player stays private after parent approval", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    const markerReps = 61_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Private Unverified Kid");
    await enablePublicVisibility(pool, kid.player_profile_id, kid.household_id);

    const upload = await postSet(kid.device_token, kid.player_profile_id, SEED_GAME, markerReps);
    expect(upload.statusCode).toBe(201);
    expect((upload.json() as { status: string }).status).toBe("held_for_parent");

    const parentId = await insertParentAccountFixture(pool, kid.household_id, { coppaVerified: false });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { sets_published: boolean }).sets_published).toBe(false);

    const pub = await pool.query<{ published_to_leaderboard: boolean }>(
      `SELECT sr.published_to_leaderboard FROM set_records sr
       JOIN game_sessions gs ON gs.id = sr.game_session_id
       WHERE gs.player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(pub.rows[0]?.published_to_leaderboard).toBe(false);

    await markerAbsentOnLeaderboard(SEED_GAME, markerReps);

    const feed = await app.inject({ method: "GET", url: "/v1/feed?limit=50" });
    expect(feed.statusCode).toBe(200);
    const feedBody = feed.json() as { items: { set: { rep_count: number } }[] };
    expect((feedBody.items ?? []).some((e) => e.set?.rep_count === markerReps)).toBe(false);
  });

  it("under-13 player with email_plus-verified parent in household can publish and appears on public leaderboard and feed", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(false);
    const markerReps = 62_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Verified Gate Kid");
    await enablePublicVisibility(pool, kid.player_profile_id, kid.household_id);
    await postSet(kid.device_token, kid.player_profile_id, SEED_GAME, markerReps);

    const parentId = await insertParentAccountFixture(pool, kid.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { sets_published: boolean }).sets_published).toBe(true);

    await markerPresentOnLeaderboard(SEED_GAME, markerReps);
    const feed = await app.inject({ method: "GET", url: "/v1/feed?limit=50" });
    const feedItems = (feed.json() as { items: { set: { rep_count: number } }[] }).items ?? [];
    expect(feedItems.some((e) => e.set?.rep_count === markerReps)).toBe(true);
  });

  it("with ALLOW_UNVERIFIED_U13_CONSENT on, self-linked unverified under-13 can publish and appear publicly", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const markerReps = 63_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Self Link Kid");
    await enablePublicVisibility(pool, kid.player_profile_id, kid.household_id);
    await postSet(kid.device_token, kid.player_profile_id, SEED_GAME, markerReps);

    const session = await selfLinkParent(kid.device_token);
    expect(session.statusCode).toBe(201);
    const body = session.json() as { parent_token: string; consent_method: string };
    expect(body.consent_method).toBe(ConsentMethod.unverified);
    expect(isCoppaVerifiedConsent(body.consent_method)).toBe(false);

    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer ${body.parent_token}` },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { sets_published: boolean }).sets_published).toBe(true);
    await markerPresentOnLeaderboard(SEED_GAME, markerReps);
  });

  it("with flag on, legacy_stub_unverified parent only keeps under-13 private", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const markerReps = 64_000 + Math.floor(Math.random() * 500);
    const kid = await claimUnder13("Legacy Stub Only");
    await enablePublicVisibility(pool, kid.player_profile_id, kid.household_id);
    await postSet(kid.device_token, kid.player_profile_id, SEED_GAME, markerReps);
    const parentId = await insertParentAccountFixture(pool, kid.household_id);
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    await markerAbsentOnLeaderboard(SEED_GAME, markerReps);
  });

  it("teen players publish regardless of consent flag or parent consent_method", async () => {
    if (skip) return;
    for (const flagOn of [false, true]) {
      setAllowUnverifiedU13Consent(flagOn);
      const markerReps = 65_000 + Math.floor(Math.random() * 500);
      const teen = await claimTeen(`Teen Flag ${flagOn}`);
      await enablePublicVisibility(pool, teen.player_profile_id, teen.household_id);
      const upload = await postSet(teen.device_token, teen.player_profile_id, SEED_GAME, markerReps);
      expect((upload.json() as { status: string }).status).toBe("posted");
      await markerPresentOnLeaderboard(SEED_GAME, markerReps);
    }
  });

  it("NODE_ENV production with flag unset disables self-link exchange", async () => {
    if (skip) return;
    const prev = snapshotConsentFlags();
    delete process.env.ALLOW_UNVERIFIED_U13_CONSENT;
    process.env.NODE_ENV = "production";
    const kid = await claimUnder13("Prod Off Exchange");
    const link = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(link.statusCode).toBe(404);
    restoreConsentFlags(prev);
  });

  it("NODE_ENV production with ALLOW_UNVERIFIED_U13_CONSENT true enables self-link exchange", async () => {
    if (skip) return;
    const prev = snapshotConsentFlags();
    process.env.NODE_ENV = "production";
    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "true";
    const kid = await claimUnder13("Prod On Exchange");
    const session = await selfLinkParent(kid.device_token);
    expect(session.statusCode).toBe(201);
    restoreConsentFlags(prev);
  });

  it("link code expires, is single-use, and revokes prior codes", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13("Link Code Rules");
    const first = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const code1 = (first.json() as { code: string }).code;

    const second = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const code2 = (second.json() as { code: string }).code;

    const staleSession = await app.inject({
      method: "POST",
      url: "/v1/parent/session",
      payload: { code: code1 },
    });
    expect(staleSession.statusCode).toBe(401);

    const ok = await app.inject({ method: "POST", url: "/v1/parent/session", payload: { code: code2 } });
    expect(ok.statusCode).toBe(201);
    const replay = await app.inject({ method: "POST", url: "/v1/parent/session", payload: { code: code2 } });
    expect(replay.statusCode).toBe(401);

    const fresh = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const code3 = (fresh.json() as { code: string }).code;
    const { hashLinkCode } = await import("../src/auth/linkCode.js");
    await pool.query(`UPDATE household_link_codes SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [
      hashLinkCode(code3),
    ]);
    const expired = await app.inject({ method: "POST", url: "/v1/parent/session", payload: { code: code3 } });
    expect(expired.statusCode).toBe(401);
  });

  it("concurrent session exchange yields exactly one 201", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13("Concurrent Code");
    const link = await app.inject({
      method: "POST",
      url: "/v1/households/me/parent-link-code",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const { code } = link.json() as { code: string };
    const results = await Promise.all([
      app.inject({ method: "POST", url: "/v1/parent/session", payload: { code } }),
      app.inject({ method: "POST", url: "/v1/parent/session", payload: { code } }),
    ]);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 401)).toHaveLength(1);
  });

  it("device token cannot access parent routes; wsp token works until revoked via API", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13("Route Guard Kid");
    const session = await selfLinkParent(kid.device_token);
    const { parent_token: wsp } = session.json() as { parent_token: string; parent_account_id: string };

    const childOnParent = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect(childOnParent.statusCode).toBe(403);

    const parentOk = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${wsp}` },
    });
    expect(parentOk.statusCode).toBe(501);

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${wsp}` },
    });
    expect(revoke.statusCode).toBe(204);
    const revokeAgain = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${wsp}` },
    });
    expect(revokeAgain.statusCode).toBe(401);

    const revoked = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${wsp}` },
    });
    expect(revoked.statusCode).toBe(401);
  });

  it("revoked wsp token cannot revoke all:true; other live credentials remain", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13("Revoke All Blocked");
    const session = await selfLinkParent(kid.device_token);
    const { parent_token: wsp, parent_account_id: parentId } = session.json() as {
      parent_token: string;
      parent_account_id: string;
    };
    const { mintParentToken } = await import("../src/auth/parentToken.js");
    const second = mintParentToken();
    await pool.query(
      `INSERT INTO parent_credentials (parent_account_id, token_hash) VALUES ($1::uuid, $2)`,
      [parentId, second.tokenHash],
    );

    const revokeSelf = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${wsp}` },
    });
    expect(revokeSelf.statusCode).toBe(204);

    const revokeAllWithDeadToken = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${wsp}` },
      payload: { all: true },
    });
    expect(revokeAllWithDeadToken.statusCode).toBe(401);

    const stillLive = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM parent_credentials
       WHERE parent_account_id = $1::uuid AND revoked_at IS NULL`,
      [parentId],
    );
    expect(stillLive.rows[0]?.count).toBe("1");

    const secondStillWorks = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${second.token}` },
    });
    expect(secondStillWorks.statusCode).toBe(501);
  });

  it("revoke with all:true revokes every credential on the parent account", async () => {
    if (skip) return;
    setAllowUnverifiedU13Consent(true);
    const kid = await claimUnder13("Revoke All Creds");
    const session = await selfLinkParent(kid.device_token);
    const { parent_token: wsp, parent_account_id: parentId } = session.json() as {
      parent_token: string;
      parent_account_id: string;
    };
    const { mintParentToken } = await import("../src/auth/parentToken.js");
    const second = mintParentToken();
    await pool.query(
      `INSERT INTO parent_credentials (parent_account_id, token_hash) VALUES ($1::uuid, $2)`,
      [parentId, second.tokenHash],
    );

    const revokeAll = await app.inject({
      method: "POST",
      url: "/v1/parent/credentials/revoke",
      headers: { authorization: `Bearer ${wsp}` },
      payload: { all: true },
    });
    expect(revokeAll.statusCode).toBe(204);

    const stillLive = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM parent_credentials
       WHERE parent_account_id = $1::uuid AND revoked_at IS NULL`,
      [parentId],
    );
    expect(stillLive.rows[0]?.count).toBe("0");

    const secondDenied = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${second.token}` },
    });
    expect(secondDenied.statusCode).toBe(401);
  });

  it("rate-limits parent session and link-code routes without affecting bootstrap", async () => {
    if (skip) return;
    const prevEnable = process.env.ENABLE_RATE_LIMITS_IN_TEST;
    const prevSessionMax = process.env.PARENT_SESSION_RATE_LIMIT_MAX;
    const prevLinkMax = process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX;
    const prevLinkDeviceMax = process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX;
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.PARENT_SESSION_RATE_LIMIT_MAX = "2";
    process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX = "2";
    process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX = "2";
    vi.resetModules();
    const { resetParentLinkCodeDeviceRateLimitBucketsForTest } = await import(
      "../src/middleware/parentLinkCodeRateLimit.js"
    );
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();

    try {
      setAllowUnverifiedU13Consent(true);
      resetParentLinkCodeDeviceRateLimitBucketsForTest();
      const kid = await claimUnder13(`Rate Parent ${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 2; i++) {
        const ok = await limitedApp.inject({
          method: "POST",
          url: "/v1/households/me/parent-link-code",
          headers: { authorization: `Bearer ${kid.device_token}` },
        });
        expect(ok.statusCode).toBe(201);
      }
      const linkLimited = await limitedApp.inject({
        method: "POST",
        url: "/v1/households/me/parent-link-code",
        headers: { authorization: `Bearer ${kid.device_token}` },
      });
      expect(linkLimited.statusCode).toBe(429);
      expect((linkLimited.json() as { code: string }).code).toBe("rate_limited");

      for (let i = 0; i < 2; i++) {
        const sessionAttempt = await limitedApp.inject({
          method: "POST",
          url: "/v1/parent/session",
          payload: { code: "NOTAREAL00" },
        });
        expect(sessionAttempt.statusCode).toBe(401);
      }
      const sessionLimited = await limitedApp.inject({
        method: "POST",
        url: "/v1/parent/session",
        payload: { code: "NOTAREAL01" },
      });
      expect(sessionLimited.statusCode).toBe(429);

      const bootstrap = await limitedApp.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(bootstrap.statusCode).toBe(200);
    } finally {
      await limitedApp.close();
      if (prevEnable === undefined) delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
      else process.env.ENABLE_RATE_LIMITS_IN_TEST = prevEnable;
      if (prevSessionMax === undefined) delete process.env.PARENT_SESSION_RATE_LIMIT_MAX;
      else process.env.PARENT_SESSION_RATE_LIMIT_MAX = prevSessionMax;
      if (prevLinkMax === undefined) delete process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX;
      else process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX = prevLinkMax;
      if (prevLinkDeviceMax === undefined) delete process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX;
      else process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX = prevLinkDeviceMax;
      vi.resetModules();
    }
  });

  it("rejects stub parent bearer when NODE_ENV is production", async () => {
    if (skip) return;
    const prev = snapshotConsentFlags();
    process.env.NODE_ENV = "production";
    const kid = await claimUnder13("Stub Prod");
    const parentId = await insertParentAccountFixture(pool, kid.household_id);
    const res = await app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(res.statusCode).toBe(401);
    restoreConsentFlags(prev);
  });

  it("claim leaves visibility toggles off in parent_settings", async () => {
    if (skip) return;
    const kid = await claimUnder13("Visibility Defaults");
    const settings = await pool.query<{
      leaderboard_opt_in: boolean;
      feed_visible_to_friends: boolean;
    }>(`SELECT leaderboard_opt_in, feed_visible_to_friends FROM parent_settings WHERE household_id = $1::uuid`, [
      kid.household_id,
    ]);
    expect(settings.rows[0]?.leaderboard_opt_in).toBe(false);
    expect(settings.rows[0]?.feed_visible_to_friends).toBe(false);
    const privacy = await pool.query(
      `SELECT show_on_leaderboard, show_display_name_publicly FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(privacy.rowCount).toBe(0);
  });
});
