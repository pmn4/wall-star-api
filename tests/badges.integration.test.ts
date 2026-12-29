import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { simulateBadgeAwardFailureForPlayerIds } from "../src/badges/awardBadges.js";
import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

describe("player badges (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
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
    return res.json() as { player_profile_id: string; device_token: string };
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

  it("first posted set awards badge_first_set and lists on GET", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge First Set Player");
    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${player.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: player.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 8,
        duration_seconds: 45,
      },
    });
    expect(setRes.statusCode).toBe(201);
    const setBody = setRes.json() as { new_badges: { id: string }[]; status: string };
    expect(setBody.status).toBe("posted");
    expect(setBody.new_badges.map((b) => b.id)).toContain("badge_first_set");

    const listRes = await app.inject({
      method: "GET",
      url: `/v1/players/${player.player_profile_id}/badges`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json() as { badges: { id: string }[] };
    expect(listed.badges.some((b) => b.id === "badge_first_set")).toBe(true);
  });

  it("idempotent POST /v1/sets does not duplicate badges", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge Replay Player");
    const clientSetId = randomUUID();
    const auth = { authorization: `Bearer ${player.device_token}` };
    const payload = {
      client_set_id: clientSetId,
      client_player_id: player.player_profile_id,
      game_id: SEED_GAME,
      total_reps: 3,
    };
    await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });

    const replay = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { new_badges: unknown[] }).new_badges).toEqual([]);

    const pool = getPool();
    const count = await pool.query(
      `SELECT COUNT(*)::int AS c FROM player_badges WHERE player_profile_id = $1::uuid AND badge_id = 'badge_first_set'`,
      [player.player_profile_id],
    );
    expect(count.rows[0]?.c).toBe(1);
  });

  it("held set awards nothing until parent approve, then awards", async () => {
    if (skip) {
      return;
    }
    const kid = await claimUnder13("Badge Held Kid");
    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: kid.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 11,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string; new_badges: unknown[] }).status).toBe("held_for_parent");
    expect((setRes.json() as { new_badges: unknown[] }).new_badges).toEqual([]);

    const pool = getPool();
    const before = await pool.query(
      `SELECT COUNT(*)::int AS c FROM player_badges WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );
    expect(before.rows[0]?.c).toBe(0);

    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, kid.household_id],
    );
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const listRes = await app.inject({
      method: "GET",
      url: `/v1/players/${kid.player_profile_id}/badges`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    const badges = (listRes.json() as { badges: { id: string }[] }).badges;
    expect(badges.some((b) => b.id === "badge_first_set")).toBe(true);
  });

  it("denied onboarding never awards badges", async () => {
    if (skip) {
      return;
    }
    const kid = await claimUnder13("Badge Denied Kid");
    await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 15,
      },
    });
    const pool = getPool();
    await pool.query(
      `UPDATE parent_approval_requests
       SET status = 'denied', resolved_at = now()
       WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );

    const listRes = await app.inject({
      method: "GET",
      url: `/v1/players/${kid.player_profile_id}/badges`,
      headers: { authorization: `Bearer ${kid.device_token}` },
    });
    expect((listRes.json() as { badges: unknown[] }).badges).toEqual([]);
  });

  it("posted set with 25+ reps awards badge_rep_25", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge Rep Club");
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${player.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: player.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 27,
      },
    });
    const ids = (setRes.json() as { new_badges: { id: string }[] }).new_badges.map((b) => b.id);
    expect(ids).toContain("badge_rep_25");
  });

  async function approveKidHeldSets(kid: {
    device_token: string;
    player_profile_id: string;
    household_id: string;
    parent_approval_request_id: string;
  }) {
    const pool = getPool();
    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, kid.household_id],
    );
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
  }

  it("parent approve publishes multiple held sets and still awards badge_first_set once", async () => {
    if (skip) {
      return;
    }
    const kid = await claimUnder13("Badge Multi Held");
    const auth = { authorization: `Bearer ${kid.device_token}` };
    for (const reps of [4, 30]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/sets",
        headers: auth,
        payload: {
          client_set_id: randomUUID(),
          client_player_id: kid.player_profile_id,
          game_id: SEED_GAME,
          total_reps: reps,
        },
      });
      expect(res.statusCode).toBe(201);
      expect((res.json() as { new_badges: unknown[] }).new_badges).toEqual([]);
    }

    await approveKidHeldSets(kid);

    const pool = getPool();
    const listRes = await app.inject({
      method: "GET",
      url: `/v1/players/${kid.player_profile_id}/badges`,
      headers: auth,
    });
    const ids = (listRes.json() as { badges: { id: string }[] }).badges.map((b) => b.id);
    expect(ids).toContain("badge_first_set");
    expect(ids).toContain("badge_rep_25");

    const count = await pool.query(
      `SELECT COUNT(*)::int AS c FROM player_badges
       WHERE player_profile_id = $1::uuid AND badge_id = 'badge_first_set'`,
      [kid.player_profile_id],
    );
    expect(count.rows[0]?.c).toBe(1);
  });

  it("parent approve with three held sets awards badge_first_set exactly once", async () => {
    if (skip) {
      return;
    }
    const kid = await claimUnder13("Badge Triple Held");
    const auth = { authorization: `Bearer ${kid.device_token}` };
    for (const reps of [3, 5, 7]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/sets",
        headers: auth,
        payload: {
          client_set_id: randomUUID(),
          client_player_id: kid.player_profile_id,
          game_id: SEED_GAME,
          total_reps: reps,
        },
      });
      expect(res.statusCode).toBe(201);
    }
    await approveKidHeldSets(kid);
    const pool = getPool();
    const count = await pool.query(
      `SELECT COUNT(*)::int AS c FROM player_badges
       WHERE player_profile_id = $1::uuid AND badge_id = 'badge_first_set'`,
      [kid.player_profile_id],
    );
    expect(count.rows[0]?.c).toBe(1);
  });

  it("parallel first posts award badge_first_set exactly once under race", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    for (let trial = 0; trial < 5; trial += 1) {
      const player = await claimTeen(`Badge Race Player ${trial}`);
      const auth = { authorization: `Bearer ${player.device_token}` };
      const posts = await Promise.all(
        Array.from({ length: 2 }, () =>
          app.inject({
            method: "POST",
            url: "/v1/sets",
            headers: auth,
            payload: {
              client_set_id: randomUUID(),
              client_player_id: player.player_profile_id,
              game_id: SEED_GAME,
              total_reps: 2,
            },
          }),
        ),
      );
      for (const res of posts) {
        expect(res.statusCode).toBe(201);
      }
      const count = await pool.query(
        `SELECT COUNT(*)::int AS c FROM player_badges
         WHERE player_profile_id = $1::uuid AND badge_id = 'badge_first_set'`,
        [player.player_profile_id],
      );
      expect(count.rows[0]?.c).toBe(1);
    }
  });

  it("omitted duration_seconds stores null and does not award badge_sixty_second_club", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge Duration Default");
    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${player.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: player.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 5,
      },
    });
    expect(setRes.statusCode).toBe(201);
    const ids = (setRes.json() as { new_badges: { id: string }[] }).new_badges.map((b) => b.id);
    expect(ids).not.toContain("badge_sixty_second_club");

    const pool = getPool();
    const row = await pool.query<{ duration_seconds: number | null; metadata: { duration_client_provided?: boolean } }>(
      `SELECT duration_seconds, metadata FROM set_records WHERE client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(row.rows[0]?.duration_seconds).toBeNull();
    expect(row.rows[0]?.metadata?.duration_client_provided).toBe(false);
  });

  it("badge award failure does not fail set upload; replay recovers badges", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge Award Recover");
    const clientSetId = randomUUID();
    const auth = { authorization: `Bearer ${player.device_token}` };
    const payload = {
      client_set_id: clientSetId,
      client_player_id: player.player_profile_id,
      game_id: SEED_GAME,
      total_reps: 6,
    };
    const playerKey = player.player_profile_id.toLowerCase();
    simulateBadgeAwardFailureForPlayerIds.add(playerKey);
    try {
      const broken = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
      expect(broken.statusCode).toBe(201);
      expect((broken.json() as { new_badges: unknown[] }).new_badges).toEqual([]);
    } finally {
      simulateBadgeAwardFailureForPlayerIds.delete(playerKey);
    }
    const nextPost = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: auth,
      payload: {
        client_set_id: randomUUID(),
        client_player_id: player.player_profile_id,
        game_id: SEED_GAME,
        total_reps: 2,
      },
    });
    expect(nextPost.statusCode).toBe(201);
    const nextIds = (nextPost.json() as { new_badges: { id: string }[] }).new_badges.map((b) => b.id);
    expect(nextIds).toContain("badge_first_set");

    const replay = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { new_badges: unknown[] }).new_badges).toEqual([]);
  });

  it("GET /v1/players/:playerId/badges enforces auth", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Badge Auth Player");
    const otherId = randomUUID();

    const noAuth = await app.inject({
      method: "GET",
      url: `/v1/players/${player.player_profile_id}/badges`,
    });
    expect(noAuth.statusCode).toBe(401);

    const wrongPlayer = await app.inject({
      method: "GET",
      url: `/v1/players/${otherId}/badges`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(wrongPlayer.statusCode).toBe(403);

    const badUuid = await app.inject({
      method: "GET",
      url: "/v1/players/not-a-uuid/badges",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(badUuid.statusCode).toBe(400);
  });
});