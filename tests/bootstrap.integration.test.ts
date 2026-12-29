import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { loadLobbyStatsForGame } from "../src/bootstrap/gameLobbyStats.js";
import { aliasRevealsPlayerId } from "../src/games/leaderboardAlias.js";
import { GENERATED_LEADERBOARD_ALIAS_PATTERN } from "../src/games/leaderboardAliasWords.js";
import * as leaderboardQuery from "../src/games/leaderboardQuery.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

type BootstrapGame = {
  client_game_id: string;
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

async function resolveBeatTheClockGameId(): Promise<string> {
  const pool = getPool();
  const gameRow = await pool.query<{ id: string }>(
    `SELECT id::text FROM games WHERE client_game_id = $1 LIMIT 1`,
    [CLIENT_GAME_ID],
  );
  const gameId = gameRow.rows[0]?.id;
  if (!gameId) {
    throw new Error("seed game missing");
  }
  return gameId;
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
    `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name)
     VALUES ($1::uuid, $2::uuid, $3)
     ON CONFLICT (player_profile_id, game_id) DO UPDATE SET display_name = EXCLUDED.display_name`,
    [playerProfileId, gameId, alias],
  );
}

describe.sequential("GET /v1/bootstrap catalog (integration)", () => {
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
    await enableLeaderboardVisibility(kid.household_id, kid.player_profile_id, gameId, `Stored_${fixtureTag()}`);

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

    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, $3)`,
      [parentId, kid.household_id, `Fixture Parent ${fixtureTag()}`],
    );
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
    const gameId = await resolveBeatTheClockGameId();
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

    const beforeHeld = await gameByClientId(CLIENT_GAME_ID);

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${claimed.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: claimed.player_profile_id,
        game_id: CLIENT_GAME_ID,
        total_reps: uniqueReps(`${tag}-held`),
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("held_for_parent");

    const afterHeld = await gameByClientId(CLIENT_GAME_ID);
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
    const alias = `WolfPack_${tag}`;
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
      alias,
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

    const parentId = randomUUID();
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, $3)`,
      [parentId, claimed.household_id, `Fixture Parent ${tag}`],
    );
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${claimed.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const game = await gameByClientId(clientRef);
    expect(game?.participant_count).toBe((beforeApprove?.participant_count ?? 0) + 1);
    expect(game?.current_leader?.leaderboard_display_name).toBe(alias);
    expect(game?.current_leader?.rep_count).toBe(leaderboardReps);
  });

  it("excludes opted-out players from participant count and leader", async () => {
    if (skip) {
      return;
    }
    const tag = fixtureTag();
    const { id: gameId, clientRef } = await createPublishedTestGame(pool);
    const alias = `OptIn_${tag}`;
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
      alias,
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
    expect(beforeBootstrap?.current_leader?.leaderboard_display_name).toBe(alias);
    expect(beforeBootstrap?.current_leader?.rep_count).toBe(reps);
    expect(beforeBoard.top?.leaderboard_display_name).toBe(alias);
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

    const aliasRow = await pool.query<{ display_name: string }>(
      `SELECT display_name FROM player_game_leaderboard_names
       WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
      [claimed.player_profile_id, gameId],
    );
    const alias = aliasRow.rows[0]?.display_name;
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

    const stats = await loadLobbyStatsForGame(pool, gameId);
    expect(stats.participant_count).toBe(2);
    expect(stats.current_leader).toBeNull();

    countSpy.mockRestore();
    rankSpy.mockRestore();
  });
});