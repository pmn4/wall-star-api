import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import {
  armTestProbeZeroCollisionForGame,
  buildFallbackDisplayNameMapForGame,
  clearTestProbeZeroCollisionForGame,
  deriveEphemeralLeaderboardAlias,
  isAllowlistedGeneratedAlias,
  resolveUniqueLeaderboardDisplayNames,
} from "../src/games/leaderboardAlias.js";
import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

async function snapshotAliasRow(
  pool: Pool,
  playerId: string,
  gameId: string,
): Promise<{ display_name: string; source: string } | undefined> {
  const row = await pool.query<{ display_name: string; source: string }>(
    `SELECT display_name, source FROM player_game_leaderboard_names
     WHERE player_profile_id = $1::uuid AND game_id = $2::uuid`,
    [playerId, gameId],
  );
  return row.rows[0];
}

describe("leaderboard alias provenance (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;

  beforeEach(() => {
    clearTestProbeZeroCollisionForGame();
  });

  afterEach(() => {
    clearTestProbeZeroCollisionForGame();
  });

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
    pool = getPool();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET leaderboard and bootstrap leave legacy alias rows unchanged and never serve legacy text", async () => {
    if (skip) {
      return;
    }
    const gameId = randomUUID();
    const clientRef = `prov-game-${gameId.slice(0, 8)}`;
    await pool.query(
      `INSERT INTO games (id, slug, title, published, client_game_id)
       VALUES ($1::uuid, $2, $3, true, $2)`,
      [gameId, clientRef, `Provenance ${clientRef}`],
    );

    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Fixture Teen", age_band: "teen" },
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

    const legacyName = "Kid Realname Smith";
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [teen.player_profile_id, gameId, legacyName],
    );
    const before = await snapshotAliasRow(pool, teen.player_profile_id, gameId);
    expect(before).toEqual({ display_name: legacyName, source: "legacy" });

    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: teen.player_profile_id,
        game_id: clientRef,
        total_reps: 42,
        duration_seconds: 60,
      },
    });
    expect(setRes.statusCode).toBe(201);

    const afterSet = await snapshotAliasRow(pool, teen.player_profile_id, gameId);
    expect(afterSet).toEqual(before);

    const board = await app.inject({ method: "GET", url: `/v1/games/${clientRef}/leaderboard?limit=1` });
    expect(board.statusCode).toBe(200);
    const boardBody = board.json() as { entries: { leaderboard_display_name: string }[] };
    const servedBoard = boardBody.entries[0]?.leaderboard_display_name;
    expect(servedBoard).toBeDefined();
    expect(servedBoard).not.toBe(legacyName);
    expect(isAllowlistedGeneratedAlias(servedBoard!)).toBe(true);
    expect(servedBoard).toBe(deriveEphemeralLeaderboardAlias(teen.player_profile_id, gameId));

    const boot = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(boot.statusCode).toBe(200);
    const bootText = JSON.stringify(boot.json());
    expect(bootText).not.toContain(legacyName);

    const afterReads = await snapshotAliasRow(pool, teen.player_profile_id, gameId);
    expect(afterReads).toEqual(before);
  });

  it("ephemeral leaderboard fallbacks are deterministic per player+game and unique in one response", () => {
    // Fixed ids: random probe-0 aliases can collide and break probe-0 identity expectations (collisions covered elsewhere).
    const gameId = "11111111-1111-4111-8111-111111111111";
    const players = Array.from({ length: 20 }, (_, i) => {
      const hex = String(i + 1).padStart(12, "0");
      return `00000000-0000-4000-8000-${hex}`;
    });
    const rows = players.map((playerProfileId) => ({
      playerProfileId,
      storedName: null,
      source: "legacy" as const,
    }));
    const fallbackMap = buildFallbackDisplayNameMapForGame(
      gameId,
      players,
      new Set<string>(),
    );
    const firstPass = resolveUniqueLeaderboardDisplayNames(rows, fallbackMap, gameId);
    const secondPass = resolveUniqueLeaderboardDisplayNames(rows, fallbackMap, gameId);
    players.forEach((playerProfileId, index) => {
      const ephemeral = deriveEphemeralLeaderboardAlias(playerProfileId, gameId);
      expect(firstPass[index]).toBe(ephemeral);
      expect(fallbackMap.get(playerProfileId)).toBe(ephemeral);
    });
    expect(new Set(firstPass).size).toBe(players.length);
    expect(secondPass).toEqual(firstPass);
  });

  it("assigns colliding fallback players in player id order deterministically", () => {
    const gameId = randomUUID();
    const first = "00000000-0000-4000-8000-000000000001";
    const second = "00000000-0000-4000-8000-000000000002";
    const shared = "Bolt1234";
    armTestProbeZeroCollisionForGame(gameId, shared);
    try {
      const ordered = buildFallbackDisplayNameMapForGame(gameId, [first, second], new Set());
      const shuffled = buildFallbackDisplayNameMapForGame(gameId, [second, first], new Set());
      const repeat = buildFallbackDisplayNameMapForGame(gameId, [first, second], new Set());
      expect(ordered.get(first)).toBe(shared);
      expect(ordered.get(second)).not.toBe(shared);
      expect(shuffled.get(first)).toBe(ordered.get(first));
      expect(shuffled.get(second)).toBe(ordered.get(second));
      expect(repeat).toEqual(ordered);
    } finally {
      clearTestProbeZeroCollisionForGame(gameId);
    }
  });

  it("regex-shaped legacy name Emma2014 is not served when source is legacy", async () => {
    if (skip) {
      return;
    }
    const gameId = randomUUID();
    const clientRef = `emma-game-${gameId.slice(0, 8)}`;
    await pool.query(
      `INSERT INTO games (id, slug, title, published, client_game_id)
       VALUES ($1::uuid, $2, $3, true, $2)`,
      [gameId, clientRef, `Emma fixture ${clientRef}`],
    );

    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Fixture Player", age_band: "teen" },
    });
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

    const legacyLooksGenerated = "Emma2014";
    await pool.query(
      `INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name, source)
       VALUES ($1::uuid, $2::uuid, $3, 'legacy')`,
      [teen.player_profile_id, gameId, legacyLooksGenerated],
    );

    await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${teen.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: teen.player_profile_id,
        game_id: clientRef,
        total_reps: 50,
        duration_seconds: 60,
      },
    });

    const board = await app.inject({ method: "GET", url: `/v1/games/${clientRef}/leaderboard?limit=1` });
    const name = (board.json() as { entries: { leaderboard_display_name: string }[] }).entries[0]
      ?.leaderboard_display_name;
    expect(name).not.toBe(legacyLooksGenerated);
    expect(name).toBe(deriveEphemeralLeaderboardAlias(teen.player_profile_id, gameId));

    const stored = await snapshotAliasRow(pool, teen.player_profile_id, gameId);
    expect(stored?.display_name).toBe(legacyLooksGenerated);
    expect(stored?.source).toBe("legacy");
  });
});
