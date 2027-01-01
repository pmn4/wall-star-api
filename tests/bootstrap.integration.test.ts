import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import {
  armLeaderFallbackFailureForTests,
  armLobbyBatchLoadFailureForTests,
  armLobbyCacheWriteHoldForTests,
  clearLeaderFallbackFailureForTests,
  clearLobbyBatchLoadFailureForTests,
  clearLobbyStatsCache,
  loadLobbyStatsByGameId,
  loadLobbyStatsForGame,
  releaseLobbyCacheWriteHoldForTests,
} from "../src/bootstrap/gameLobbyStats.js";
import { readCachedLobbyStatsByGameId } from "../src/bootstrap/lobbyStatsCache.js";
import { aliasRevealsPlayerId, deriveEphemeralLeaderboardAlias } from "../src/games/leaderboardAlias.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import * as leaderboardQuery from "../src/games/leaderboardQuery.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { insertParentAccountFixture } from "./parentTestFixtures.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

type BootstrapGame = {
  client_game_id: string;
  mode: "grinder" | "locked_in";
  participant_count: number;
  current_leader: { leaderboard_display_name: string; rep_count: number } | null;
  routine: { phases: Array<{ phase_index: number; title: string }> } | null;
};

const CLIENT_GAME_ID = "game-team-wed";
const SECRET_KID_NAME = "Secret Kid Name";

/** Unique suffix so tests stay rerunnable on a shared integration DB. */
function fixtureTag(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8);
}

/** High unique rep totals (int4-safe) to avoid cross-file leaderboard collisions in CI. */
function uniqueReps(salt: string): number {
  const n = Number.parseInt(salt.replace(/-/g, "").slice(0, 10), 16);
  return 2_100_000_000 + (n % 47_483_647);
}

async function createPublishedTestGame(pool: Pool): Promise<{ id: string; clientRef: string }> {
  const id = randomUUID();
  const clientRef = `bootstrap-game-${id.slice(0, 8)}`;
  await pool.query(
    `INSERT INTO games (id, slug, title, published, client_game_id)
     VALUES ($1::uuid, $2, $3, true, $2)`,
    [id, clientRef, `Bootstrap fixture ${clientRef}`],
  );
  return { id, clientRef };
}

async function enableLeaderboardVisibility(
  householdId: string,
  playerProfileId: string,
  gameId: string,
  alias: string,
): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
    [householdId],
  );
  await pool.query(
    `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
     VALUES ($1::uuid, true)
     ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
    [playerProfileId],
  );
  await pool.query(
    `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
     VALUES ($1::uuid, $2::uuid, $3, 'legacy')
     ON CONFLICT (player_profile_id, game_id) DO UPDATE SET display_name = EXCLUDED.display_name, source = 'legacy'`,
    [playerProfileId, gameId, alias],
  );
}

describe.sequential("GET /v1/bootstrap catalog (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;

  beforeAll(async () => {
    process.env.BOOTSTRAP_LOBBY_CACHE_MS = "0";
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  beforeEach(() => {
    clearLobbyStatsCache();
  });

  afterAll(async () => {
    await app.close();
  });

  async function fullBootstrap(): Promise<unknown> {
    const res = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  async function gameByClientId(clientId: string): Promise<BootstrapGame | undefined> {
    const body = (await fullBootstrap()) as { catalog: { games: BootstrapGame[] } };
    return body.catalog.games.find((g) => g.client_game_id === clientId);
  }

  async function leaderboardSnapshot(gameClientRef: string): Promise<{
    total: number;
    top: { leaderboard_display_name: string; best_total_reps: number } | null;
  }> {
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${gameClientRef}/leaderboard?limit=1`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      pagination: { total: number };
      entries: { leaderboard_display_name: string; best_total_reps: number }[];
    };
    return { total: body.pagination.total, top: body.entries[0] ?? null };
  }

  it("published game with no eligible participants has zero count and null leader", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const inserted = await pool.query<{ id: string; client_game_id: string }>(
      `INSERT INTO games (slug, title, published, client_game_id)
       VALUES ($1, $2, true, $3)
       RETURNING id::text, client_game_id`,
      [`empty-game-${tag}`, `Empty Fixture ${tag}`, `empty-game-${tag}`],
    );
    const clientId = inserted.rows[0]!.client_game_id;
    const game = await gameByClientId(clientId);
    expect(game).toBeDefined();
    expect(game?.participant_count).toBe(0);
    expect(game?.current_leader).toBeNull();
    const board = await leaderboardSnapshot(clientId);
    expect(board.total).toBe(0);
    expect(board.top).toBeNull();
    await pool.query(`DELETE FROM games WHERE id = $1::uuid`, [inserted.rows[0]!.id]);
  });

  it("works without Authorization and returns enriched game catalog", async () => {
    if (skip) {
      return;
    }
    const body = (await fullBootstrap()) as {
      catalog: {
        games: BootstrapGame[];
        routines: unknown[];
      };
    };
    expect(body.catalog.routines.length).toBeGreaterThan(0);
    const beat = body.catalog.games.find((g) => g.client_game_id === CLIENT_GAME_ID);
    expect(beat).toBeDefined();
    expect(typeof beat?.participant_count).toBe("number");
    expect(beat?.routine?.phases?.length).toBeGreaterThan(0);
  });

  it("full bootstrap JSON exposes no private identity fields for under-13 leader", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const markerReps = uniqueReps(`${fixtureTag()}-privacy`);

    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: SECRET_KID_NAME, age_band: "under13" },
    });
    expect(claim.statusCode).toBe(201);
    const kid = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
    await enableLeaderboardVisibility(kid.household_id, kid.player_profile_id, gameId, SECRET_KID_NAME);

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

    const parentId = await insertParentAccountFixture(pool, kid.household_id, {
      coppaVerified: true,
      displayName: `Fixture Parent ${fixtureTag()}`,
    });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const body = await fullBootstrap();
    expectNoPrivateIdentityFields(body, SECRET_KID_NAME);

    const game = (body as { catalog: { games: BootstrapGame[] } }).catalog.games.find(
      (g) => g.client_game_id === clientRef,
    );
    expect(game?.participant_count).toBe(1);
    expect(game?.current_leader?.leaderboard_display_name).not.toBe(SECRET_KID_NAME);
    expect(game?.current_leader?.rep_count).toBe(markerReps);
  });

  it("held_for_parent set does not affect participant count or leader", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: `Fixture Hidden ${tag}`,
        age_band: "under13",
        device_install_id: randomUUID(),
        claim_secret: `${tag}`.padEnd(32, "x"),
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await enableLeaderboardVisibility(
      claimed.household_id,
      claimed.player_profile_id,
      gameId,
      `Coyote_${tag}`,
    );

    const beforeHeld = await gameByClientId(clientRef);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimed.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claimed.player_profile_id,
        game_id: clientRef,
        total_reps: uniqueReps(`${tag}-held`),
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("held_for_parent");

    const afterHeld = await gameByClientId(clientRef);
    expect(afterHeld?.participant_count).toBe(beforeHeld?.participant_count);
    expect(afterHeld?.current_leader?.leaderboard_display_name ?? null).toBe(
      beforeHeld?.current_leader?.leaderboard_display_name ?? null,
    );
  });

  it("after parent approval published set updates count and leader display name", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const freeTextAlias = `WolfPack_${tag}`;
    const leaderboardReps = uniqueReps(`${tag}-approve`);
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: `Fixture Leader ${tag}`,
        age_band: "under13",
        device_install_id: randomUUID(),
        claim_secret: `${tag}leader`.padEnd(32, "y"),
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
    await enableLeaderboardVisibility(
      claimed.household_id,
      claimed.player_profile_id,
      gameId,
      freeTextAlias,
    );

    const beforeApprove = await gameByClientId(clientRef);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimed.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claimed.player_profile_id,
        game_id: clientRef,
        total_reps: leaderboardReps,
      },
    });
    expect(setRes.statusCode).toBe(201);

    const parentId = await insertParentAccountFixture(pool, claimed.household_id, {
      coppaVerified: true,
      displayName: `Fixture Parent ${tag}`,
    });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claimed.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const game = await gameByClientId(clientRef);
    expect(game?.participant_count).toBe((beforeApprove?.participant_count ?? 0) + 1);
    const servedAlias = game?.current_leader?.leaderboard_display_name;
    expect(servedAlias).toBeDefined();
    expect(servedAlias).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expect(servedAlias).not.toBe(freeTextAlias);
    expect(game?.current_leader?.rep_count).toBe(leaderboardReps);
  });

  it("excludes opted-out players from participant count and leader", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const freeTextAlias = `OptIn_${tag}`;
    const reps = uniqueReps(`${tag}-optout`);
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: `Fixture OptOut ${tag}`,
        age_band: "teen",
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await enableLeaderboardVisibility(
      claimed.household_id,
      claimed.player_profile_id,
      gameId,
      freeTextAlias,
    );

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimed.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claimed.player_profile_id,
        game_id: clientRef,
        total_reps: reps,
      },
    });
    expect(setRes.statusCode).toBe(201);

    const beforeBootstrap = await gameByClientId(clientRef);
    const beforeBoard = await leaderboardSnapshot(clientRef);
    expect(beforeBootstrap?.participant_count).toBe(1);
    expect(beforeBoard.total).toBe(1);
    expect(beforeBootstrap?.current_leader?.leaderboard_display_name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expect(beforeBootstrap?.current_leader?.leaderboard_display_name).not.toBe(freeTextAlias);
    expect(beforeBootstrap?.current_leader?.rep_count).toBe(reps);
    expect(beforeBoard.top?.leaderboard_display_name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expect(beforeBoard.top?.best_total_reps).toBe(reps);

    await pool.query(
      `UPDATE player_game_privacy SET show_on_leaderboard = false WHERE player_profile_id = $1::uuid`,
      [claimed.player_profile_id],
    );

    const afterBootstrap = await gameByClientId(clientRef);
    const afterBoard = await leaderboardSnapshot(clientRef);
    expect(afterBootstrap?.participant_count).toBe(0);
    expect(afterBoard.total).toBe(0);
    expect(afterBootstrap?.current_leader).toBeNull();
    expect(afterBoard.top).toBeNull();
  });

  it("published set upload assigns server alias and includes player in lobby stats", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const claimName = `Fixture No Alias ${tag}`;
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: claimName,
        age_band: "teen",
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [claimed.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true)
       ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [claimed.player_profile_id],
    );

    const reps = uniqueReps(`${tag}-noalias`);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimed.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claimed.player_profile_id,
        game_id: clientRef,
        total_reps: reps,
      },
    });
    expect(setRes.statusCode).toBe(201);

    const aliasRow = await pool.query<{ display_name: string; source: string }>(
      `SELECT display_name, source FROM player_game_leaderboard_names
       WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
      [claimed.player_profile_id, gameId],
    );
    const alias = aliasRow.rows[0]?.display_name;
    expect(aliasRow.rows[0]?.source).toBe("generated");
    expect(alias).toBeDefined();
    expect(alias).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
    expect(aliasRevealsPlayerId(alias!, claimed.player_profile_id)).toBe(false);
    expect(alias).not.toBe(claimName);

    const game = await gameByClientId(clientRef);
    expect(game?.participant_count).toBe(1);
    expect(game?.current_leader?.leaderboard_display_name).toBe(alias);
    expect(game?.current_leader?.rep_count).toBe(reps);
    expectNoPrivateIdentityFields(await fullBootstrap(), claimName);
  });

  it("omits current_leader when alias resolution fails but keeps participant_count", async () => {
    if (skip) {
      return;
    }
    const { id: gameId } = await createPublishedTestGame(pool);
    const countSpy = vi.spyOn(leaderboardQuery, "countLeaderboardParticipants").mockResolvedValue(2);
    const rankSpy = vi
      .spyOn(leaderboardQuery, "rankPublishedLeaderboard")
      .mockRejectedValue(new Error("simulated alias failure"));

    try {
      const stats = await loadLobbyStatsForGame(pool, gameId);
      expect(stats.participant_count).toBe(2);
      expect(stats.current_leader).toBeNull();
    } finally {
      countSpy.mockRestore();
      rankSpy.mockRestore();
    }
  });

  it("never serves manually inserted free-text alias on bootstrap or leaderboard", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const reps = uniqueReps(`${fixtureTag()}-freetext`);
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: SECRET_KID_NAME, age_band: "teen" },
    });
    expect(claim.statusCode).toBe(201);
    const teen = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await enableLeaderboardVisibility(teen.household_id, teen.player_profile_id, gameId, SECRET_KID_NAME);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: teen.player_profile_id,
        game_id: clientRef,
        total_reps: reps,
      },
    });
    expect(setRes.statusCode).toBe(201);

    const bootstrapJson = await fullBootstrap();
    const bootstrapText = JSON.stringify(bootstrapJson);
    expect(bootstrapText).not.toContain(SECRET_KID_NAME);
    const game = (bootstrapJson as { catalog: { games: BootstrapGame[] } }).catalog.games.find(
      (g) => g.client_game_id === clientRef,
    );
    expect(game?.current_leader?.leaderboard_display_name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);

    const board = await leaderboardSnapshot(clientRef);
    expect(JSON.stringify(board)).not.toContain(SECRET_KID_NAME);
    expect(board.top?.leaderboard_display_name).toMatch(GENERATED_LEADERBOARD_ALIAS_PATTERN);
  });

  it("bootstrap lobby cache invalidates immediately after parent approval publishes sets", async () => {
    if (skip) {
      return;
    }
    const prevTtl = process.env.BOOTSTRAP_LOBBY_CACHE_MS;
    process.env.BOOTSTRAP_LOBBY_CACHE_MS = "5000";
    clearLobbyStatsCache();

    const tag = fixtureTag();
    const { clientRef } = await createPublishedTestGame(pool);
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: `Cache Fixture ${tag}`,
        age_band: "under13",
        device_install_id: randomUUID(),
        claim_secret: `${tag}cache`.padEnd(32, "z"),
      },
    });
    expect(claim.statusCode).toBe(201);
    const kid = claim.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
      parent_approval_request_id: string;
    };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [kid.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true) ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [kid.player_profile_id],
    );

    await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${kid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: kid.player_profile_id,
        game_id: clientRef,
        total_reps: uniqueReps(`${tag}-cache-held`),
      },
    });

    const before = await gameByClientId(clientRef);
    expect(before?.participant_count ?? 0).toBe(0);
    await gameByClientId(clientRef);

    const parentId = await insertParentAccountFixture(pool, kid.household_id, {
      coppaVerified: true,
      displayName: `Parent ${tag}`,
    });
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const after = await gameByClientId(clientRef);
    expect(after?.participant_count).toBe(1);

    process.env.BOOTSTRAP_LOBBY_CACHE_MS = prevTtl ?? "0";
    clearLobbyStatsCache();
  });

  async function seedPublishedLeaderForGame(
    gameClientRef: string,
    tag: string,
    reps: number,
  ): Promise<void> {
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Lobby Batch ${tag}`, age_band: "teen" },
    });
    expect(claim.statusCode).toBe(201);
    const teen = claim.json() as { player_profile_id: string; device_token: string; household_id: string };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [teen.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true) ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [teen.player_profile_id],
    );
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: teen.player_profile_id,
        game_id: gameClientRef,
        total_reps: reps,
        duration_seconds: 60,
      },
    });
    expect(setRes.statusCode).toBe(201);
  }

  async function countQueriesForLobbyLoad(extraPublishedGames: number): Promise<number> {
    const extraIds: string[] = [];
    for (let i = 0; i < extraPublishedGames; i++) {
      const tag = `${fixtureTag()}-${i}`;
      const row = await pool.query<{ id: string; slug: string }>(
        `INSERT INTO games (slug, title, published, client_game_id)
         VALUES ($1, $2, true, $1) RETURNING id::text, slug`,
        [`lobby-batch-${tag}`, `Batch ${i}`],
      );
      extraIds.push(row.rows[0]!.id);
      await seedPublishedLeaderForGame(row.rows[0]!.slug, tag, uniqueReps(tag));
    }

    clearLobbyStatsCache();
    let queryCalls = 0;
    const origQuery = pool.query.bind(pool);
    const spy = vi.spyOn(pool, "query").mockImplementation((...args: Parameters<typeof pool.query>) => {
      queryCalls += 1;
      return origQuery(...args);
    });

    try {
      await loadLobbyStatsByGameId(pool);
    } finally {
      spy.mockRestore();
    }
    for (const id of extraIds) {
      await pool.query(`DELETE FROM games WHERE id = $1::uuid`, [id]);
    }
    clearLobbyStatsCache();
    return queryCalls;
  }

  it("loadLobbyStatsByGameId query count does not scale linearly with published game count", async () => {
    if (skip) {
      return;
    }
    const baselineGames = 1;
    const manyGames = 5;
    const queriesFew = await countQueriesForLobbyLoad(baselineGames);
    const queriesMany = await countQueriesForLobbyLoad(manyGames);
    expect(queriesMany).toBe(queriesFew);
  });

  it("returns 200 when fallback resolution fails for one game and omits that leader", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const teen = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Fallback fail ${fixtureTag()}`, age_band: "teen" },
    });
    const body = teen.json() as { player_profile_id: string; device_token: string; household_id: string };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [body.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true) ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [body.player_profile_id],
    );
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [body.player_profile_id, gameId, `Legacy fail ${fixtureTag()}`],
    );
    const reps = uniqueReps(`${fixtureTag()}-legacy-lead`);
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${body.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: body.player_profile_id,
        game_id: clientRef,
        total_reps: reps,
        duration_seconds: 60,
      },
    });
    expect(setRes.statusCode).toBe(201);
    try {
      clearLobbyStatsCache();
      armLeaderFallbackFailureForTests(gameId);
      const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(boot.statusCode).toBe(200);
      const game = (
        boot.json() as { catalog: { games: BootstrapGame[] } }
      ).catalog.games.find((g) => g.client_game_id === clientRef);
      expect(game?.current_leader).toBeNull();
    } finally {
      clearLeaderFallbackFailureForTests(gameId);
      clearLobbyStatsCache();
    }
  });

  it("returns 503 when lobby batch load fails without an unhandled rejection, then recovers", async () => {
    if (skip) {
      return;
    }
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      clearLobbyStatsCache();
      armLobbyBatchLoadFailureForTests();
      const failed = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(failed.statusCode).toBe(503);
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(rejections).toHaveLength(0);

      clearLobbyBatchLoadFailureForTests();
      clearLobbyStatsCache();
      const ok = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(ok.statusCode).toBe(200);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      clearLobbyBatchLoadFailureForTests();
      clearLobbyStatsCache();
    }
  });

  it("bootstrap current_leader matches leaderboard display name when fallback collides with stored alias", async () => {
    if (skip) {
      return;
    }
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const leader = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Bootstrap parity ${fixtureTag()}`, age_band: "teen" },
    });
    expect(leader.statusCode).toBe(201);
    const teen = leader.json() as { player_profile_id: string; device_token: string; household_id: string };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [teen.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true) ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [teen.player_profile_id],
    );
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [teen.player_profile_id, gameId, `Legacy bootstrap ${fixtureTag()}`],
    );
    const holder = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: `Holder ${fixtureTag()}`, age_band: "teen" },
    });
    const holderBody = holder.json() as { player_profile_id: string; device_token: string; household_id: string };
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = true WHERE household_id = $1::uuid`,
      [holderBody.household_id],
    );
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, true) ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
      [holderBody.player_profile_id],
    );
    const collidingStored = deriveEphemeralLeaderboardAlias(teen.player_profile_id, gameId);
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'generated')`,
      [holderBody.player_profile_id, gameId, collidingStored],
    );
    const leaderReps = uniqueReps(`${fixtureTag()}-lead`);
    const holderReps = leaderReps - 1;
    const postLeader = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: teen.player_profile_id,
        game_id: clientRef,
        total_reps: leaderReps,
        duration_seconds: 60,
      },
    });
    expect(postLeader.statusCode).toBe(201);
    const postHolder = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${holderBody.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: holderBody.player_profile_id,
        game_id: clientRef,
        total_reps: holderReps,
        duration_seconds: 60,
      },
    });
    expect(postHolder.statusCode).toBe(201);

    clearLobbyStatsCache();
    const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(boot.statusCode).toBe(200);
    const game = (
      boot.json() as { catalog: { games: BootstrapGame[] } }
    ).catalog.games.find((g) => g.client_game_id === clientRef);
    const board = await app.inject({
      method: "GET",
      url: `/v1/games/${clientRef}/leaderboard?limit=5`,
    });
    const entries = (
      board.json() as { entries: { best_total_reps: number; leaderboard_display_name: string }[] }
    ).entries;
    expect(game?.current_leader?.rep_count).toBe(leaderReps);
    expect(entries[0]?.best_total_reps).toBe(leaderReps);
    expect(game?.current_leader?.leaderboard_display_name).toBe(entries[0]?.leaderboard_display_name);
    expect(game?.current_leader?.leaderboard_display_name).not.toBe(collidingStored);
  });

  it("includes mode grinder in bootstrap when games.mode uses the column default", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const inserted = await pool.query<{ id: string; client_game_id: string }>(
      `INSERT INTO games (slug, title, published, client_game_id)
       VALUES ($1, $2, true, $1)
       RETURNING id::text, client_game_id`,
      [`mode-default-${tag}`, `Mode Default ${tag}`],
    );
    const clientId = inserted.rows[0]!.client_game_id;
    const res = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(res.statusCode).toBe(200);
    const row = (
      res.json() as { catalog: { games: { client_game_id: string; mode: string }[] } }
    ).catalog.games.find((g) => g.client_game_id === clientId);
    expect(row).toBeDefined();
    expect(row).toHaveProperty("mode", "grinder");

    await pool.query(`DELETE FROM games WHERE id = $1::uuid`, [inserted.rows[0]!.id]);
  });

  it("includes mode locked_in in bootstrap when games.mode is locked_in", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const inserted = await pool.query<{ id: string; client_game_id: string }>(
      `INSERT INTO games (slug, title, published, client_game_id, mode)
       VALUES ($1, $2, true, $1, 'locked_in')
       RETURNING id::text, client_game_id`,
      [`mode-locked-${tag}`, `Mode Locked ${tag}`],
    );
    const clientId = inserted.rows[0]!.client_game_id;
    const game = await gameByClientId(clientId);
    expect(game).toBeDefined();
    expect(game).toHaveProperty("mode", "locked_in");

    await pool.query(`DELETE FROM games WHERE id = $1::uuid`, [inserted.rows[0]!.id]);
  });

  it("rejects invalid games.mode at the database layer", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    await expect(
      pool.query(
        `INSERT INTO games (slug, title, published, mode)
         VALUES ($1, $2, true, 'invalid_mode')`,
        [`mode-bad-${tag}`, `Bad Mode ${tag}`],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("serves mode on bootstrap even when lobby stats are cached", async () => {
    if (skip) {
      return;
    }
    const prevTtl = process.env.BOOTSTRAP_LOBBY_CACHE_MS;
    process.env.BOOTSTRAP_LOBBY_CACHE_MS = "60000";
    clearLobbyStatsCache();

    const tag = fixtureTag();
    const inserted = await pool.query<{ id: string; client_game_id: string }>(
      `INSERT INTO games (slug, title, published, client_game_id, mode)
       VALUES ($1, $2, true, $1, 'grinder')
       RETURNING id::text, client_game_id`,
      [`mode-cache-${tag}`, `Mode Cache ${tag}`],
    );
    const clientId = inserted.rows[0]!.client_game_id;

    try {
      await app.inject({ method: "GET", url: "/v1/bootstrap" });
      expect(readCachedLobbyStatsByGameId()).not.toBeNull();

      await pool.query(`UPDATE games SET mode = 'locked_in' WHERE id = $1::uuid`, [
        inserted.rows[0]!.id,
      ]);

      const res = await app.inject({ method: "GET", url: "/v1/bootstrap" });
      const row = (
        res.json() as { catalog: { games: { client_game_id: string; mode?: string }[] } }
      ).catalog.games.find((g) => g.client_game_id === clientId);
      expect(row?.mode).toBe("locked_in");
    } finally {
      process.env.BOOTSTRAP_LOBBY_CACHE_MS = prevTtl ?? "0";
      clearLobbyStatsCache();
      await pool.query(`DELETE FROM games WHERE id = $1::uuid`, [inserted.rows[0]!.id]);
    }
  });

  it("in-flight lobby stats load does not repopulate cache after invalidation", async () => {
    if (skip) {
      return;
    }
    const prevTtl = process.env.BOOTSTRAP_LOBBY_CACHE_MS;
    process.env.BOOTSTRAP_LOBBY_CACHE_MS = "60000";
    clearLobbyStatsCache();

    await createPublishedTestGame(pool);

    try {
      armLobbyCacheWriteHoldForTests();
      const inFlight = loadLobbyStatsByGameId(pool);
      await createPublishedTestGame(pool);
      clearLobbyStatsCache();
      releaseLobbyCacheWriteHoldForTests();
      await inFlight;

      expect(readCachedLobbyStatsByGameId()).toBeNull();

      await loadLobbyStatsByGameId(pool);
      expect(readCachedLobbyStatsByGameId()).not.toBeNull();
    } finally {
      releaseLobbyCacheWriteHoldForTests();
      process.env.BOOTSTRAP_LOBBY_CACHE_MS = prevTtl ?? "0";
      clearLobbyStatsCache();
    }
  });
});
