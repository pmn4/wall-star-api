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
import { mintDeviceToken } from "../src/auth/deviceToken.js";
import { getPool } from "../src/db.js";
import {
  restoreConsentFlags,
  setAllowUnverifiedU13Consent,
  snapshotConsentFlags,
  type ConsentFlagSnapshot,
} from "./consentFlagEnv.js";
import { insertParentWithWspToken } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

async function createPublishedTestGame(pool: Pool): Promise<string> {
  const id = randomUUID();
  const clientRef = `parent-settings-${id.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [id, clientRef, `Settings test ${clientRef}`],
  );
  return clientRef;
}

describe("parent household settings (integration)", () => {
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

  async function claimUnder13(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "under13" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
  }

  async function postSet(token: string, playerId: string, gameRef: string, reps: number) {
    return app.inject({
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
  }

  function patchSettings(parentToken: string, leaderboard_opt_in: boolean) {
    return app.inject({
      method: "PATCH",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { leaderboard_opt_in },
    });
  }

  function getSettings(parentToken: string) {
    return app.inject({
      method: "GET",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${parentToken}` },
    });
  }

  async function playerOnLeaderboard(gameRef: string, markerReps: number): Promise<boolean> {
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${gameRef}/leaderboard?limit=100`,
    });
    expect(res.statusCode).toBe(200);
    const entries = (res.json() as { entries: { best_total_reps: number }[] }).entries;
    return entries.some((e) => e.best_total_reps === markerReps);
  }

  it("GET returns leaderboard_opt_in false by default", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen("Theo N.");
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const res = await getSettings(parentToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ leaderboard_opt_in: false });
  });

  it("GET returns 200 false when parent_settings row is missing and does not insert a row", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen("Missing Row Kid");
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await pool.query(`DELETE FROM parent_settings WHERE household_id = $1::uuid`, [kid.household_id]);

    const before = await pool.query(`SELECT 1 FROM parent_settings WHERE household_id = $1::uuid`, [
      kid.household_id,
    ]);
    expect(before.rowCount).toBe(0);

    const res = await getSettings(parentToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ leaderboard_opt_in: false });

    const after = await pool.query(`SELECT 1 FROM parent_settings WHERE household_id = $1::uuid`, [kid.household_id]);
    expect(after.rowCount).toBe(0);
  });

  it("PATCH true creates parent_settings when missing and opts in only players present in the transaction", async () => {
    if (skip) {
      return;
    }
    const gameRef = await createPublishedTestGame(pool);
    const markerReps = 56_000 + Math.floor(Math.random() * 1000);
    const kid = await claimTeen(`Patch Upsert ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await pool.query(`DELETE FROM parent_settings WHERE household_id = $1::uuid`, [kid.household_id]);

    const setRes = await postSet(kid.device_token, kid.player_profile_id, gameRef, markerReps);
    expect((setRes.json() as { status: string }).status).toBe("posted");

    const patch = await patchSettings(parentToken, true);
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toEqual({ leaderboard_opt_in: true });

    const settings = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    expect(settings.rows[0]?.leaderboard_opt_in).toBe(true);

    const privacy = await pool.query<{ show_on_leaderboard: boolean }>(
      `SELECT show_on_leaderboard FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(privacy.rows[0]?.show_on_leaderboard).toBe(true);
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(true);
  });

  it("PATCH true then GET reflects opt-in and the player appears on the games leaderboard", async () => {
    if (skip) {
      return;
    }
    const gameRef = await createPublishedTestGame(pool);
    const markerReps = 52_000 + Math.floor(Math.random() * 1000);
    const kid = await claimTeen(`Leader Theo ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const setRes = await postSet(kid.device_token, kid.player_profile_id, gameRef, markerReps);
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("posted");
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(false);

    const patch = await patchSettings(parentToken, true);
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toEqual({ leaderboard_opt_in: true });

    const privacy = await pool.query<{ show_on_leaderboard: boolean }>(
      `SELECT show_on_leaderboard FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(privacy.rows[0]?.show_on_leaderboard).toBe(true);

    const getAfter = await getSettings(parentToken);
    expect(getAfter.json()).toEqual({ leaderboard_opt_in: true });
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(true);
  });

  it("PATCH false removes the household from the games leaderboard", async () => {
    if (skip) {
      return;
    }
    const gameRef = await createPublishedTestGame(pool);
    const markerReps = 53_000 + Math.floor(Math.random() * 1000);
    const kid = await claimTeen(`Opt Out ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const setRes = await postSet(kid.device_token, kid.player_profile_id, gameRef, markerReps);
    expect((setRes.json() as { status: string }).status).toBe("posted");
    await patchSettings(parentToken, true);
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(true);

    const off = await patchSettings(parentToken, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ leaderboard_opt_in: false });
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(false);
  });

  it("PATCH true surfaces only published sets; held sets stay off the leaderboard", async () => {
    if (skip) {
      return;
    }
    const gameRef = await createPublishedTestGame(pool);
    const gameId = (
      await pool.query<{ id: string }>(`SELECT id::text FROM games WHERE client_game_id = $1 LIMIT 1`, [gameRef])
    ).rows[0]?.id;
    expect(gameId).toBeDefined();
    const publishedReps = 54_100 + Math.floor(Math.random() * 100);
    const heldReps = 54_200 + Math.floor(Math.random() * 100);
    const kid = await claimTeen(`Held Mix ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });

    const posted = await postSet(kid.device_token, kid.player_profile_id, gameRef, publishedReps);
    expect((posted.json() as { status: string }).status).toBe("posted");

    const sessionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id::text`,
        [gameId, kid.player_profile_id],
      )
    ).rows[0]?.id;
    await pool.query(
      `INSERT INTO set_records (client_set_id, game_session_id, rep_count, duration_seconds, published_to_leaderboard)
       VALUES ($1::uuid, $2::uuid, $3, 30, false)`,
      [randomUUID(), sessionId, heldReps],
    );

    await patchSettings(parentToken, true);
    expect(await playerOnLeaderboard(gameRef, publishedReps)).toBe(true);
    expect(await playerOnLeaderboard(gameRef, heldReps)).toBe(false);

    const pubFlags = await pool.query<{ published_to_leaderboard: boolean; rep_count: number }>(
      `SELECT sr.published_to_leaderboard, sr.rep_count
       FROM set_records sr
       JOIN game_sessions gs ON gs.id = sr.game_session_id
       WHERE gs.player_profile_id = $1::uuid
       ORDER BY sr.rep_count ASC`,
      [kid.player_profile_id],
    );
    expect(pubFlags.rows).toHaveLength(2);
    expect(pubFlags.rows[0]?.published_to_leaderboard).toBe(true);
    expect(pubFlags.rows[1]?.published_to_leaderboard).toBe(false);
  });

  it("parent settings only touch the authenticated household", async () => {
    if (skip) {
      return;
    }
    const kidA = await claimTeen(`House A ${randomUUID().slice(0, 6)}`);
    const kidB = await claimTeen(`House B ${randomUUID().slice(0, 6)}`);
    const { parentToken: parentA } = await insertParentWithWspToken(pool, kidA.household_id, {
      coppaVerified: true,
    });
    const { parentToken: parentB } = await insertParentWithWspToken(pool, kidB.household_id, {
      coppaVerified: true,
    });
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard, show_display_name_publicly)
       VALUES ($1::uuid, true, true)`,
      [kidB.player_profile_id],
    );

    expect((await getSettings(parentA)).json()).toEqual({ leaderboard_opt_in: false });
    expect((await patchSettings(parentA, true)).statusCode).toBe(200);
    expect((await getSettings(parentA)).json()).toEqual({ leaderboard_opt_in: true });
    expect((await getSettings(parentB)).json()).toEqual({ leaderboard_opt_in: false });

    const rowB = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kidB.household_id],
    );
    expect(rowB.rows[0]?.leaderboard_opt_in).toBe(false);

    const privacyB = await pool.query<{ show_on_leaderboard: boolean; show_display_name_publicly: boolean }>(
      `SELECT show_on_leaderboard, show_display_name_publicly
       FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kidB.player_profile_id],
    );
    expect(privacyB.rows[0]?.show_on_leaderboard).toBe(true);
    expect(privacyB.rows[0]?.show_display_name_publicly).toBe(true);
  });

  it("players added after opt-in stay hidden until parent PATCHes true again", async () => {
    if (skip) {
      return;
    }
    const gameRef = await createPublishedTestGame(pool);
    const markerReps = 55_000 + Math.floor(Math.random() * 1000);
    const kid = await claimTeen(`Older ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await patchSettings(parentToken, true);

    const siblingId = randomUUID();
    await pool.query(
      `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
       VALUES ($1::uuid, $2::uuid, 'Riley N.', false)`,
      [siblingId, kid.household_id],
    );
    const { token: siblingToken, tokenHash: siblingHash } = mintDeviceToken();
    await pool.query(
      `INSERT INTO device_credentials (household_id, player_profile_id, token_hash)
       VALUES ($1::uuid, $2::uuid, $3)`,
      [kid.household_id, siblingId, siblingHash],
    );

    const hiddenRow = await pool.query<{ show_on_leaderboard: boolean | null }>(
      `SELECT show_on_leaderboard FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [siblingId],
    );
    expect(hiddenRow.rows[0]?.show_on_leaderboard ?? false).toBe(false);

    const setRes = await postSet(siblingToken, siblingId, gameRef, markerReps);
    expect((setRes.json() as { status: string }).status).toBe("posted");
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(false);

    await patchSettings(parentToken, true);
    expect(await playerOnLeaderboard(gameRef, markerReps)).toBe(true);
  });

  it("under-13 without VPC: PATCH true is 403 parent_consent_required and value stays false", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`U13 Block ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: false });

    const res = await patchSettings(parentToken, true);
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("parent_consent_required");

    const row = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    expect(row.rows[0]?.leaderboard_opt_in).toBe(false);
  });

  it("under-13 with verified VPC: PATCH true succeeds", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`U13 OK ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    const res = await patchSettings(parentToken, true);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ leaderboard_opt_in: true });
  });

  it("consent revoke sets leaderboard_opt_in and show_on_leaderboard back to false", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Revoke Opt ${randomUUID().slice(0, 6)}`);
    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, 'VPC Parent', $3, now())`,
      [parentId, kid.household_id, ConsentMethod.emailPlus],
    );
    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'revoke-opt@test.local', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentId,
        hashConsentCode("000099"),
        hashConsentLinkToken("link-revoke-opt"),
        hashConsentRevokeToken(revokeToken),
      ],
    );
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });
    await patchSettings(parentToken, true);
    const beforeRevoke = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    expect(beforeRevoke.rows[0]?.leaderboard_opt_in).toBe(true);

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(revoke.statusCode).toBe(200);

    const after = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    expect(after.rows[0]?.leaderboard_opt_in).toBe(false);
    const privacy = await pool.query<{ show_on_leaderboard: boolean }>(
      `SELECT show_on_leaderboard FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(privacy.rows[0]?.show_on_leaderboard).toBe(false);
  });

  it("after consent revoke, PATCH true returns 403 using in-transaction VPC check", async () => {
    if (skip) {
      return;
    }
    setAllowUnverifiedU13Consent(false);
    const kid = await claimUnder13(`Revoke Then Patch ${randomUUID().slice(0, 6)}`);
    const { parentToken, parentAccountId } = await insertParentWithWspToken(pool, kid.household_id, {
      coppaVerified: true,
    });
    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'post-revoke@test.local', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentAccountId,
        hashConsentCode("000188"),
        hashConsentLinkToken("link-post-revoke"),
        hashConsentRevokeToken(revokeToken),
      ],
    );

    const revoke = await app.inject({
      method: "POST",
      url: "/v1/parent/consent/revoke",
      payload: { revoke_token: revokeToken },
    });
    expect(revoke.statusCode).toBe(200);

    const patch = await patchSettings(parentToken, true);
    expect(patch.statusCode).toBe(403);
    expect((patch.json() as { code: string }).code).toBe("parent_consent_required");

    const settings = await pool.query<{ leaderboard_opt_in: boolean }>(
      `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    expect(settings.rows[0]?.leaderboard_opt_in).toBe(false);
    const privacyRows = await pool.query<{ show_on_leaderboard: boolean }>(
      `SELECT show_on_leaderboard FROM player_game_privacy WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(privacyRows.rows.every((r) => r.show_on_leaderboard === false)).toBe(true);
  });

  it("returns 400 for invalid PATCH bodies", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Bad Body ${randomUUID().slice(0, 6)}`);
    const { parentToken } = await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true });

    const nonBool = await app.inject({
      method: "PATCH",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { leaderboard_opt_in: "yes" },
    });
    expect(nonBool.statusCode).toBe(400);
    expect((nonBool.json() as { code: string }).code).toBe("validation_error");

    const extraKey = await app.inject({
      method: "PATCH",
      url: "/v1/parent/settings",
      headers: { authorization: `Bearer ${parentToken}` },
      payload: { leaderboard_opt_in: true, taunts_enabled: true },
    });
    expect(extraKey.statusCode).toBe(400);
  });

  it("returns 401 without parent authorization", async () => {
    if (skip) {
      return;
    }
    const unauthGet = await app.inject({ method: "GET", url: "/v1/parent/settings" });
    expect(unauthGet.statusCode).toBe(401);
    const unauthPatch = await app.inject({
      method: "PATCH",
      url: "/v1/parent/settings",
      payload: { leaderboard_opt_in: true },
    });
    expect(unauthPatch.statusCode).toBe(401);
  });

  it("concurrent PATCH settings lock and consent revoke complete without deadlock", async () => {
    if (skip) {
      return;
    }
    const kid = await claimTeen(`Deadlock Guard ${randomUUID().slice(0, 6)}`);
    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, 'VPC Parent', $3, now())`,
      [parentId, kid.household_id, ConsentMethod.emailPlus],
    );
    const revokeToken = `rvk-${randomUUID()}`;
    await pool.query(
      `INSERT INTO parent_consent_requests (
         household_id, parent_account_id, channel, destination,
         code_hash, link_token_hash, revoke_token_hash, expires_at, confirmed_at
       ) VALUES ($1::uuid, $2::uuid, 'email', 'deadlock-guard@test.local', $3, $4, $5, now() + interval '1 day', now())`,
      [
        kid.household_id,
        parentId,
        hashConsentCode("000277"),
        hashConsentLinkToken("link-deadlock-guard"),
        hashConsentRevokeToken(revokeToken),
      ],
    );
    await patchSettings(
      (await insertParentWithWspToken(pool, kid.household_id, { coppaVerified: true })).parentToken,
      true,
    );

    const holding = await pool.connect();
    let holdingCommitted = false;
    try {
      await holding.query("BEGIN");
      await holding.query(
        `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid FOR UPDATE`,
        [kid.household_id],
      );
      await holding.query(
        `SELECT id::text FROM player_profiles WHERE household_id = $1::uuid FOR SHARE`,
        [kid.household_id],
      );

      const holderPid = (
        await holding.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)
      ).rows[0]?.pid;
      expect(holderPid).toBeDefined();

      const revokePromise = app.inject({
        method: "POST",
        url: "/v1/parent/consent/revoke",
        payload: { revoke_token: revokeToken },
      });

      const overlapDeadline = Date.now() + 5000;
      let revokeBlockedOnHolder = false;
      while (Date.now() < overlapDeadline) {
        const blocked = await pool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM pg_stat_activity blocked
             WHERE blocked.pid <> $1::int
               AND blocked.wait_event_type = 'Lock'
               AND blocked.datname = current_database()
               AND $1::int = ANY (pg_blocking_pids(blocked.pid))
           ) AS waiting`,
          [holderPid],
        );
        if (blocked.rows[0]?.waiting) {
          revokeBlockedOnHolder = true;
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }
      expect(revokeBlockedOnHolder).toBe(true);

      let revokeSettledBeforeCommit = false;
      void revokePromise.then(() => {
        revokeSettledBeforeCommit = true;
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(revokeSettledBeforeCommit).toBe(false);

      await holding.query("COMMIT");
      holdingCommitted = true;

      const revoke = await revokePromise;
      expect(revoke.statusCode).toBe(200);
      expect((revoke.json() as { revoked: boolean }).revoked).toBe(true);
    } finally {
      if (!holdingCommitted) {
        await holding.query("ROLLBACK").catch(() => undefined);
      }
      holding.release();
    }
  });
});
