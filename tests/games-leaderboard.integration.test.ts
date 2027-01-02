import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clearLobbyStatsCache } from "../src/bootstrap/gameLobbyStats.js";
import { buildApp } from "../src/app.js";
import {
  armLeaderboardRankTestBarrierForTests,
  clearLeaderboardRankTestBarrierForTests,
} from "../src/games/leaderboardQuery.js";
import {
  aliasRevealsPlayerId,
  armTestProbeZeroCollisionForGame,
  clearTestProbeZeroCollisionForGame,
  deriveEphemeralLeaderboardAlias,
  ensureLeaderboardAlias,
} from "../src/games/leaderboardAlias.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { insertParentAccountFixture } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME_CLIENT_ID = "game-team-wed";
const SEED_GAME_UUID = "d4444444-4444-4444-8444-444444444444";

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

async function createPublishedTestGame(pool: Pool): Promise<{ id: string; clientRef: string }> {
  const id = randomUUID();
  const clientRef = `test-game-${id.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [id, clientRef, `Integration game ${clientRef}`],
  );
  return { id, clientRef };
}

async function claimTeen(
  app: Awaited<ReturnType<typeof buildApp>>,
  pool: Pool,
  displayName: string,
): Promise<{ player_profile_id: string; device_token: string; household_id: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/onboarding/claim",
    payload: { display_name: displayName, age_band: "teen" },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { player_profile_id: string; device_token: string; household_id: string };
  await enableLeaderboardForPlayer(pool, body.player_profile_id, body.household_id);
  return body;
}

async function loadGameStoredGeneratedNames(pool: Pool, gameId: string): Promise<Set<string>> {
  const result = await pool.query<{ display_name: string }>(
    `SELECT display_name FROM player_game_leaderboard_names
     WHERE game_id = $1::uuid AND source = 'generated'`,
    [gameId],
  );
  const names = new Set<string>();
  for (const row of result.rows) {
    if (GENERATED_LEADERBOARD_ALIAS_PATTERN.test(row.display_name.trim())) {
      names.add(row.display_name.trim());
    }
  }
  return names;
}

/**
 * Reimplements the documented fallback rule (sorted player ids, increment disambiguator until unused)
 * so expectations do not call the production map builder under test.
 */
function independentExpectedFallbackName(
  gameId: string,
  playerId: string,
  allFallbackPlayerIds: string[],
  storedGenerated: ReadonlySet<string>,
): string {
  const sorted = [...allFallbackPlayerIds].sort();
  const taken = new Set(storedGenerated);
  for (const id of sorted) {
    let found = false;
    for (let attempt = 0; attempt < 256; attempt++) {
      const candidate = deriveEphemeralLeaderboardAlias(id, gameId, attempt);
      if (!taken.has(candidate)) {
        taken.add(candidate);
        if (id === playerId) {
          return candidate;
        }
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error("test fixture could not assign fallback name");
    }
  }
  throw new Error("player id was not in fallback set");
}

async function postSet(
  app: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  playerId: string,
  gameRef: string,
  totalReps: number,
): Promise<void> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/sets",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      client_set_id: randomUUID(),
      client_player_id: playerId,
      game_id: gameRef,
      total_reps: totalReps,
      duration_seconds: 60,
    },
  });
  expect(res.statusCode).toBe(201);
}

describe("games + leaderboard (integration)", () => {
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
    const { clientRef } = await createPublishedTestGame(pool);
    const markerReps = 50_000 + Math.floor(Math.random() * 1000);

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
    await enableLeaderboardForPlayer(pool, kid.player_profile_id, kid.household_id);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: clientRef,
        total_reps: markerReps,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("held_for_parent");

    const before = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    expect(before.statusCode).toBe(200);
    const beforeBody = before.json() as { entries: { best_total_reps: number }[] };
    expect(beforeBody.entries.some((e) => e.best_total_reps === markerReps)).toBe(false);
    expectNoPrivateIdentityFields(beforeBody);

    const parentId = await insertParentAccountFixture(pool, kid.household_id, { coppaVerified: true });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    expect(after.statusCode).toBe(200);
    const afterBody = after.json() as { entries: { best_total_reps: number; leaderboard_display_name: string }[] };
    const row = afterBody.entries.find((e) => e.best_total_reps === markerReps);
    expect(row).toBeDefined();
    expect(row?.leaderboard_display_name).not.toBe("Secret Kid Name");
    expectNoPrivateIdentityFields(afterBody);
  });

  it("excludes players when household leaderboard_opt_in is false", async () => {
    if (skip) {
      return;
    }
    const { clientRef } = await createPublishedTestGame(pool);
    const markerReps = 51_000 + Math.floor(Math.random() * 1000);

    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Opt Out Kid", age_band: "under13" },
    });
    const kid = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true)
       ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [kid.player_profile_id],
    );
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = false WHERE household_id = $1::uuid`,
      [kid.household_id],
    );

    await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: clientRef,
        total_reps: markerReps,
      },
    });

    const parentId = await insertParentAccountFixture(pool, kid.household_id, { coppaVerified: true });
    await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });

    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    const body = res.json() as { entries: { best_total_reps: number }[] };
    expect(body.entries.some((e) => e.best_total_reps === markerReps)).toBe(false);
  });

  it("rejected (denied) players never appear on leaderboard", async () => {
    if (skip) {
      return;
    }
    const { clientRef } = await createPublishedTestGame(pool);
    const deniedMarker = 52_000 + Math.floor(Math.random() * 1000);
    const publishedMarker = 52_500 + Math.floor(Math.random() * 1000);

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
        game_id: clientRef,
        total_reps: deniedMarker,
      },
    });
    await pool.query(
      `UPDATE parent_approval_requests
       SET status = 'denied', resolved_at = now()
       WHERE player_profile_id = $1::uuid`,
      [kid.player_profile_id],
    );

    const teen = await claimTeen(app, pool, "Published Rival");
    await postSet(app, teen.device_token, teen.player_profile_id, clientRef, publishedMarker);

    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    const body = res.json() as { entries: { best_total_reps: number }[] };
    expect(body.entries.some((e) => e.best_total_reps === deniedMarker)).toBe(false);
    expect(body.entries.some((e) => e.best_total_reps === publishedMarker)).toBe(true);
  });

  it("ranks by best_total_reps with deterministic tiebreak on isolated game", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const tieReps = 40;
    const playerA = randomUUID();
    const playerB = randomUUID();
    const householdId = randomUUID();
    await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
    await pool.query(
      `INSERT INTO parent_settings (household_id, leaderboard_opt_in) VALUES ($1::uuid, true)`,
      [householdId],
    );
    await pool.query(
      `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
       VALUES ($1::uuid, $3::uuid, 'Fixture A Real', false),
              ($2::uuid, $3::uuid, 'Fixture B Real', false)`,
      [playerA, playerB, householdId],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true), ($2::uuid, true)`,
      [playerA, playerB],
    );
    const sessionA = (
      await pool.query(
        `INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id`,
        [gameId, playerA],
      )
    ).rows[0]?.id;
    const sessionB = (
      await pool.query(
        `INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id`,
        [gameId, playerB],
      )
    ).rows[0]?.id;
    const earlier = new Date("2026-01-01T12:00:00.000Z");
    const later = new Date("2026-01-02T12:00:00.000Z");
    await pool.query(
      `INSERT INTO set_records (client_set_id, game_session_id, rep_count, duration_seconds, published_to_leaderboard, uploaded_at)
       VALUES ($1::uuid, $2::uuid, $7, 60, true, $4),
              ($3::uuid, $5::uuid, $7, 60, true, $6)`,
      [randomUUID(), sessionA, randomUUID(), earlier, sessionB, later, tieReps],
    );

    const aliasEarlier = await ensureLeaderboardAlias(pool, playerA, gameId);
    const aliasLater = await ensureLeaderboardAlias(pool, playerB, gameId);

    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      entries: { rank: number; best_total_reps: number; leaderboard_display_name: string }[];
    };
    const tied = body.entries.filter((e) => e.best_total_reps === tieReps);
    expect(tied).toHaveLength(2);
    expect(tied[0]?.rank).toBeLessThan(tied[1]?.rank ?? 0);
    expect(tied[0]?.leaderboard_display_name).toBe(aliasEarlier);
    expect(tied[1]?.leaderboard_display_name).toBe(aliasLater);
    expectNoPrivateIdentityFields(body);
  });

  it("orders ranks numerically with 12+ players across pages", async () => {
    if (skip) {
      return;
    }
    const { clientRef } = await createPublishedTestGame(pool);
    const baseReps = 60_000 + Math.floor(Math.random() * 1000);
    for (let i = 0; i < 12; i++) {
      const teen = await claimTeen(app, pool, `Rank Page ${randomUUID()}`);
      await postSet(app, teen.device_token, teen.player_profile_id, clientRef, baseReps + 12 - i);
    }

    const full = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100&offset=0`,
    });
    const fullBody = full.json() as { entries: { rank: number }[] };
    expect(fullBody.entries.length).toBe(12);
    const ranks = fullBody.entries.map((e) => e.rank);
    expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    const pages: number[] = [];
    for (const offset of [0, 5, 10]) {
      const page = await app.inject({
        method: "GET",
        url: `/v1/games/${clientRef}/leaderboard?limit=5&offset=${offset}`,
      });
      const body = page.json() as { entries: { rank: number }[] };
      pages.push(...body.entries.map((e) => e.rank));
    }
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("paginates isolated game without cross-test leakage", async () => {
    if (skip) {
      return;
    }
    const { clientRef } = await createPublishedTestGame(pool);
    const base = 70_000 + Math.floor(Math.random() * 1000);
    for (let i = 0; i < 3; i++) {
      const teen = await claimTeen(app, pool, `Page ${i}`);
      await postSet(app, teen.device_token, teen.player_profile_id, clientRef, base + 3 - i);
    }
    const page1 = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=2&offset=0`,
    });
    const page2 = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=2&offset=2`,
    });
    const p1 = page1.json() as { entries: { rank: number }[]; pagination: { total: number } };
    const p2 = page2.json() as { entries: { rank: number }[] };
    expect(p1.pagination.total).toBe(3);
    const ranks = [...p1.entries, ...p2.entries].map((e) => e.rank);
    expect(ranks).toEqual([1, 2, 3]);
  });

  it("returns 400 for invalid leaderboard pagination params including offset cap", async () => {
    if (skip) {
      return;
    }
    const cases = [
      "limit=0",
      "limit=101",
      "limit=abc",
      "offset=-1",
      "offset=1.5",
      "offset=10001",
      "offset=99999999999999999999",
    ];
    for (const qs of cases) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/games/${SEED_GAME_CLIENT_ID}/leaderboard?${qs}`,
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });

  it("does not serve the same display name for fallback and later stored generated alias on one page", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const leader = await claimTeen(app, pool, `Collision Leader ${randomUUID().slice(0, 6)}`);
    const holder = await claimTeen(app, pool, `Collision Holder ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [leader.player_profile_id, gameId, `Legacy leader ${gameId.slice(0, 8)}`],
    );
    const collidingStored = deriveEphemeralLeaderboardAlias(leader.player_profile_id, gameId);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'generated')`,
      [holder.player_profile_id, gameId, collidingStored],
    );
    const leaderReps = 90_000 + Math.floor(Math.random() * 1000);
    const holderReps = 80_000 + Math.floor(Math.random() * 1000);
    await postSet(app, leader.device_token, leader.player_profile_id, clientRef, leaderReps);
    await postSet(app, holder.device_token, holder.player_profile_id, clientRef, holderReps);

    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=10`,
    });
    expect(board.statusCode).toBe(200);
    const entries = (board.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] })
      .entries;
    const leaderEntry = entries.find((e) => e.best_total_reps === leaderReps);
    const holderEntry = entries.find((e) => e.best_total_reps === holderReps);
    const gameStoredGenerated = await loadGameStoredGeneratedNames(pool, gameId);
    const fallbackPlayerIds = [leader.player_profile_id, holder.player_profile_id];
    const expectedLeaderName = independentExpectedFallbackName(
      gameId,
      leader.player_profile_id,
      fallbackPlayerIds,
      gameStoredGenerated,
    );
    expect(holderEntry?.leaderboard_display_name).toBe(collidingStored);
    expect(leaderEntry?.leaderboard_display_name).not.toBe(collidingStored);
    expect(leaderEntry?.leaderboard_display_name).toBe(expectedLeaderName);
    expect(new Set(entries.map((e) => e.leaderboard_display_name)).size).toBe(entries.length);
  });

  it("serves the same fallback alias for a player across paginated leaderboard pages", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const top = await claimTeen(app, pool, `Page Top ${randomUUID().slice(0, 6)}`);
    const legacy = await claimTeen(app, pool, `Page Legacy ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [legacy.player_profile_id, gameId, `Legacy pager ${gameId.slice(0, 8)}`],
    );
    const storedCollision = deriveEphemeralLeaderboardAlias(legacy.player_profile_id, gameId);
    const blocker = await claimTeen(app, pool, `Page Blocker ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'generated')`,
      [blocker.player_profile_id, gameId, storedCollision],
    );
    const topReps = 95_000 + Math.floor(Math.random() * 1000);
    const legacyReps = 85_000 + Math.floor(Math.random() * 1000);
    const blockerReps = 75_000 + Math.floor(Math.random() * 1000);
    await postSet(app, top.device_token, top.player_profile_id, clientRef, topReps);
    await postSet(app, legacy.device_token, legacy.player_profile_id, clientRef, legacyReps);
    await postSet(app, blocker.device_token, blocker.player_profile_id, clientRef, blockerReps);

    const full = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=10`,
    });
    const page = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=1&offset=1`,
    });
    const fromFull = (
      full.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] }
    ).entries.find((e) => e.best_total_reps === legacyReps)?.leaderboard_display_name;
    const fromPage = (
      page.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] }
    ).entries[0]?.leaderboard_display_name;
    expect(fromFull).toBeDefined();
    expect(fromPage).toBe(fromFull);
    const gameStoredGenerated = await loadGameStoredGeneratedNames(pool, gameId);
    const fallbackPlayerIds = [top.player_profile_id, legacy.player_profile_id, blocker.player_profile_id];
    expect(fromPage).toBe(
      independentExpectedFallbackName(gameId, legacy.player_profile_id, fallbackPlayerIds, gameStoredGenerated),
    );
  });

  it("serves unique fallback after two consecutive stored candidate collisions across views", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const leader = await claimTeen(app, pool, `Double Block ${randomUUID().slice(0, 6)}`);
    const blocker0 = await claimTeen(app, pool, `Block0 ${randomUUID().slice(0, 6)}`);
    const blocker1 = await claimTeen(app, pool, `Block1 ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [leader.player_profile_id, gameId, `Legacy double ${gameId.slice(0, 8)}`],
    );
    const stored0 = deriveEphemeralLeaderboardAlias(leader.player_profile_id, gameId, 0);
    const stored1 = deriveEphemeralLeaderboardAlias(leader.player_profile_id, gameId, 1);
    const expectedLeader = deriveEphemeralLeaderboardAlias(leader.player_profile_id, gameId, 2);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'generated'), ($4::uuid, $2::uuid, $5, 'generated')`,
      [blocker0.player_profile_id, gameId, stored0, blocker1.player_profile_id, stored1],
    );
    const leaderReps = 96_000;
    const b0Reps = 94_000;
    const b1Reps = 92_000;
    await postSet(app, leader.device_token, leader.player_profile_id, clientRef, leaderReps);
    await postSet(app, blocker0.device_token, blocker0.player_profile_id, clientRef, b0Reps);
    await postSet(app, blocker1.device_token, blocker1.player_profile_id, clientRef, b1Reps);

    const gameStoredGenerated = await loadGameStoredGeneratedNames(pool, gameId);
    const fallbackPlayerIds = [
      leader.player_profile_id,
      blocker0.player_profile_id,
      blocker1.player_profile_id,
    ];
    expect(
      independentExpectedFallbackName(gameId, leader.player_profile_id, fallbackPlayerIds, gameStoredGenerated),
    ).toBe(expectedLeader);

    const full = await app.inject({ method: "GET", url: `/v1/games/${clientRef}/leaderboard?limit=10` });
    expect(full.statusCode).toBe(200);
    const fullEntries = (full.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] })
      .entries;
    const leaderFromFull = fullEntries.find((e) => e.best_total_reps === leaderReps)?.leaderboard_display_name;
    expect(leaderFromFull).toBe(expectedLeader);
    expect(new Set(fullEntries.map((e) => e.leaderboard_display_name)).size).toBe(fullEntries.length);

    const page = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=1&offset=0`,
    });
    expect(page.statusCode).toBe(200);
    expect(
      (page.json() as { entries: { leaderboard_display_name: string }[] }).entries[0]?.leaderboard_display_name,
    ).toBe(expectedLeader);

    clearLobbyStatsCache();
    const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(boot.statusCode).toBe(200);
    const game = (
      boot.json() as { catalog: { games: { client_game_id: string; current_leader: { leaderboard_display_name: string } | null }[] } }
    ).catalog.games.find((g) => g.client_game_id === clientRef);
    expect(game?.current_leader?.leaderboard_display_name).toBe(expectedLeader);
  });

  it("keeps distinct fallback names when two fallback players share a first candidate", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const shared = "Bolt1234";
    armTestProbeZeroCollisionForGame(gameId, shared);
    const teenA = await claimTeen(app, pool, `First ${randomUUID().slice(0, 6)}`);
    const teenB = await claimTeen(app, pool, `Second ${randomUUID().slice(0, 6)}`);
    const [lowerId, higherId] = [teenA.player_profile_id, teenB.player_profile_id].sort();
    const expectedLower = shared;
    const expectedHigher = deriveEphemeralLeaderboardAlias(higherId, gameId, 1);

    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy'), ($4::uuid, $2::uuid, $5, 'legacy')`,
      [teenA.player_profile_id, gameId, "legacy-a", teenB.player_profile_id, "legacy-b"],
    );

    const leaderReps = 97_000;
    const secondReps = leaderReps - 1;
    const leader =
      teenA.player_profile_id === lowerId
        ? { token: teenA.device_token, id: teenA.player_profile_id }
        : { token: teenB.device_token, id: teenB.player_profile_id };
    const runner =
      teenA.player_profile_id === higherId
        ? { token: teenA.device_token, id: teenA.player_profile_id }
        : { token: teenB.device_token, id: teenB.player_profile_id };
    try {
      await postSet(app, leader.token, leader.id, clientRef, leaderReps);
      await postSet(app, runner.token, runner.id, clientRef, secondReps);

      const gameStoredGenerated = await loadGameStoredGeneratedNames(pool, gameId);
      const fallbackPlayerIds = [teenA.player_profile_id, teenB.player_profile_id];
      expect(independentExpectedFallbackName(gameId, lowerId, fallbackPlayerIds, gameStoredGenerated)).toBe(
        expectedLower,
      );
      expect(independentExpectedFallbackName(gameId, higherId, fallbackPlayerIds, gameStoredGenerated)).toBe(
        expectedHigher,
      );

      const full = await app.inject({ method: "GET", url: `/v1/games/${clientRef}/leaderboard?limit=10` });
      expect(full.statusCode).toBe(200);
      const fullEntries = (full.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] })
        .entries;
      expect(fullEntries.find((e) => e.best_total_reps === leaderReps)?.leaderboard_display_name).toBe(expectedLower);
      expect(fullEntries.find((e) => e.best_total_reps === secondReps)?.leaderboard_display_name).toBe(expectedHigher);
      expect(new Set(fullEntries.map((e) => e.leaderboard_display_name)).size).toBe(fullEntries.length);

      const page = await app.inject({ method: "GET", url: `/v1/games/${clientRef}/leaderboard?limit=1&offset=1` });
      expect(page.statusCode).toBe(200);
      expect(
        (page.json() as { entries: { leaderboard_display_name: string }[] }).entries[0]?.leaderboard_display_name,
      ).toBe(expectedHigher);

      clearLobbyStatsCache();
      const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(boot.statusCode).toBe(200);
      const game = (
        boot.json() as {
          catalog: { games: { client_game_id: string; current_leader: { leaderboard_display_name: string } | null }[] };
        }
      ).catalog.games.find((g) => g.client_game_id === clientRef);
      expect(game?.current_leader?.leaderboard_display_name).toBe(expectedLower);
    } finally {
      clearTestProbeZeroCollisionForGame(gameId);
    }
  });

  it("server-generated alias is stable and does not embed player id", async () => {
    if (skip) {
      return;
    }
    const { clientRef } = await createPublishedTestGame(pool);
    const marker = 80_000 + Math.floor(Math.random() * 1000);
    const teen = await claimTeen(app, pool, "Alias Test Real Name");
    await postSet(app, teen.device_token, teen.player_profile_id, clientRef, marker);

    const first = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    const second = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=100`,
    });
    const a = first.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] };
    const b = second.json() as { entries: { leaderboard_display_name: string; best_total_reps: number }[] };
    const nameA = a.entries.find((e) => e.best_total_reps === marker)?.leaderboard_display_name;
    const nameB = b.entries.find((e) => e.best_total_reps === marker)?.leaderboard_display_name;
    expect(nameA).toBeDefined();
    expect(nameA).toBe(nameB);
    expect(GENERATED_LEADERBOARD_ALIAS_PATTERN.test(nameA ?? "")).toBe(true);
    expect(aliasRevealsPlayerId(nameA ?? "", teen.player_profile_id)).toBe(false);
    expectNoPrivateIdentityFields(a);
  });

  it("returns 200 when a generated alias lands between leaderboard page read and fallback map", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const teen = await claimTeen(app, pool, `Barrier ${randomUUID().slice(0, 6)}`);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [teen.player_profile_id, gameId, "legacy-barrier-label"],
    );
    const marker = 81_000 + Math.floor(Math.random() * 500);
    await postSet(app, teen.device_token, teen.player_profile_id, clientRef, marker);

    const takenAlias = "Bolt5678";
    try {
      armLeaderboardRankTestBarrierForTests(async ({ gameId: barrierGameId, pagePlayerIds, pool: outer }) => {
        if (barrierGameId !== gameId || !pagePlayerIds.includes(teen.player_profile_id)) {
          return;
        }
        await outer.query(
          `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
           VALUES ($1::uuid, $2::uuid, $3, 'generated')
           ON CONFLICT (player_profile_id, game_id) DO UPDATE
           SET display_name = EXCLUDED.display_name, source = 'generated'`,
          [teen.player_profile_id, gameId, takenAlias],
        );
      });

      const board = await app.inject({
        method: "GET",
        url: `/v1/games/${clientRef}/leaderboard?limit=10`,
      });
      expect(board.statusCode).toBe(200);
      const entries = (board.json() as { entries: { best_total_reps: number }[] }).entries;
      expect(entries.some((e) => e.best_total_reps === marker)).toBe(true);
    } finally {
      clearLeaderboardRankTestBarrierForTests();
    }
  });
});
