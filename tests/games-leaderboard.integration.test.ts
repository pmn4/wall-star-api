import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { fallbackLeaderboardDisplayName } from "../src/games/leaderboardDisplayName.js";
import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME_CLIENT_ID = "game-team-wed";
const SEED_GAME_UUID = "d4444444-4444-4444-8444-444444444444";

async function claimTeen(
  app: Awaited<ReturnType<typeof buildApp>>,
  displayName: string,
): Promise<{ player_profile_id: string; device_token: string; household_id: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/onboarding/claim",
    payload: { display_name: displayName, age_band: "teen" },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { player_profile_id: string; device_token: string; household_id: string };
}

async function postSet(
  app: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  playerId: string,
  totalReps: number,
): Promise<void> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/sets",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      client_set_id: randomUUID(),
      client_player_id: playerId,
      game_id: SEED_GAME_CLIENT_ID,
      total_reps: totalReps,
      duration_seconds: 60,
    },
  });
  expect(res.statusCode).toBe(201);
}

function expectNoPrivateIdentityFields(payload: unknown): void {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/"display_name"/);
  expect(text).not.toMatch(/"player_profile_id"/);
  expect(text).not.toMatch(/"household_id"/);
}

describe("games + leaderboard (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /v1/games/:gameId returns seed game by client_game_id", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { game: Record<string, unknown> };
    expect(body.game.id).toBe(SEED_GAME_UUID);
    expect(body.game.slug).toBe("beat-the-clock-60");
    expect(body.game.title).toBe("Beat the Clock (60s)");
    expect(Array.isArray(body.game.badges)).toBe(true);
  });

  it("GET /v1/games/:gameId returns 404 for unknown game", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${randomUUID()}`,
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { code: string }).code).toBe("not_found");
  });

  it("held set is absent until parent approval publishes it", async () => {
    if (skip) {
      return;
    }
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Secret Kid Name", age_band: "under13" },
    });
    expect(claim.statusCode).toBe(201);
    const kid = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };

    const clientSetId = randomUUID();
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: kid.player_profile_id,
        game_id: SEED_GAME_CLIENT_ID,
        total_reps: 77,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("held_for_parent");

    const before = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard`,
    });
    expect(before.statusCode).toBe(200);
    const beforeBody = before.json() as { entries: { best_total_reps: number }[] };
    expect(beforeBody.entries.some((e) => e.best_total_reps === 77)).toBe(false);
    expectNoPrivateIdentityFields(beforeBody);

    const parentId = randomUUID();
    const pool = getPool();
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

    const after = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard`,
    });
    expect(after.statusCode).toBe(200);
    const afterBody = after.json() as { entries: { best_total_reps: number; leaderboard_display_name: string }[] };
    const row = afterBody.entries.find((e) => e.best_total_reps === 77);
    expect(row).toBeDefined();
    expect(row?.leaderboard_display_name).not.toBe("Secret Kid Name");
    expectNoPrivateIdentityFields(afterBody);
  });

  it("rejected (denied) players never appear on leaderboard", async () => {
    if (skip) {
      return;
    }
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Denied Kid", age_band: "under13" },
    });
    const kid = claim.json() as { player_profile_id: string; device_token: string };
    await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: SEED_GAME_CLIENT_ID,
        total_reps: 99,
      },
    });

    const pool = getPool();
    await pool.query(
      `UPDATE parent_approval_requests
       SET status = 'denied', resolved_at = now()
       WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );

    const teen = await claimTeen(app, "Published Rival");
    await postSet(app, teen.device_token, teen.player_profile_id, 50);

    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { entries: { best_total_reps: number }[] };
    expect(body.entries.some((e) => e.best_total_reps === 99)).toBe(false);
    expect(body.entries.some((e) => e.best_total_reps === 50)).toBe(true);
  });

  it("ranks by best_total_reps with deterministic tiebreak", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const gameId = SEED_GAME_UUID;
    const playerA = randomUUID();
    const playerB = randomUUID();
    const householdId = randomUUID();
    await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
    await pool.query(
      `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
       VALUES ($1::uuid, $3::uuid, 'Fixture A Real', false),
              ($2::uuid, $3::uuid, 'Fixture B Real', false)`,
      [playerA, playerB, householdId],
    );
    const sessionA = (
      await pool.query(`INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id`, [
        gameId,
        playerA,
      ])
    ).rows[0]?.id;
    const sessionB = (
      await pool.query(`INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id`, [
        gameId,
        playerB,
      ])
    ).rows[0]?.id;
    const earlier = new Date("2026-01-01T12:00:00.000Z");
    const later = new Date("2026-01-02T12:00:00.000Z");
    await pool.query(
      `INSERT INTO set_records (client_set_id, game_session_id, rep_count, duration_seconds, published_to_leaderboard, uploaded_at)
       VALUES ($1::uuid, $2::uuid, 40, 60, true, $4),
              ($3::uuid, $5::uuid, 40, 60, true, $6)`,
      [randomUUID(), sessionA, randomUUID(), earlier, sessionB, later],
    );

    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard?limit=100`,
    });
    const body = res.json() as {
      entries: { rank: number; best_total_reps: number; leaderboard_display_name: string }[];
    };
    const tied = body.entries.filter((e) => e.best_total_reps === 40);
    expect(tied.length).toBe(2);
    expect(tied[0]?.rank).toBeLessThan(tied[1]?.rank ?? 0);
    const earlierPlayer = playerA;
    expect(tied[0]?.leaderboard_display_name).toBe(fallbackLeaderboardDisplayName(earlierPlayer));
    expectNoPrivateIdentityFields(body);
  });

  it("paginates leaderboard without duplicates across pages", async () => {
    if (skip) {
      return;
    }
    for (let i = 0; i < 3; i++) {
      const teen = await claimTeen(app, `Paginate Player ${i}`);
      await postSet(app, teen.device_token, teen.player_profile_id, 10 + i);
    }
    const page1 = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard?limit=2&offset=0`,
    });
    const page2 = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard?limit=2&offset=2`,
    });
    expect(page1.statusCode).toBe(200);
    expect(page2.statusCode).toBe(200);
    const p1 = page1.json() as { entries: { rank: number }[]; pagination: { total: number } };
    const p2 = page2.json() as { entries: { rank: number }[] };
    expect(p1.pagination.total).toBeGreaterThanOrEqual(3);
    const ranks = [...p1.entries, ...p2.entries].map((e) => e.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("returns 400 for invalid leaderboard pagination params", async () => {
    if (skip) {
      return;
    }
    const cases = ["limit=0", "limit=101", "limit=abc", "offset=-1", "offset=1.5"];
    for (const qs of cases) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard?${qs}`,
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });

  it("uses stored per-game leaderboard display name when present", async () => {
    if (skip) {
      return;
    }
    const teen = await claimTeen(app, "Real Name Hidden");
    await postSet(app, teen.device_token, teen.player_profile_id, 33);
    const pool = getPool();
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'SpeedyStick_42')`,
      [teen.player_profile_id, SEED_GAME_UUID],
    );
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard`,
    });
    const body = res.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] };
    const row = body.entries.find((e) => e.best_total_reps === 33);
    expect(row?.leaderboard_display_name).toBe("SpeedyStick_42");
    expectNoPrivateIdentityFields(body);
  });
});