import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { simulateAliasFailureForPlayerIds } from "../src/games/leaderboardAlias.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";

type SetUploadBody = {
  id: string;
  client_set_id: string;
  status: string;
  publish_status: string;
  idempotent: boolean;
  personal_best: { total_reps: number; is_new_pb: boolean };
  streak: { consecutive_days: number };
};

describe("POST /v1/sets upload stats and hardening (integration)", () => {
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
    return res.json() as { player_profile_id: string; device_token: string };
  }

  async function postSet(
    token: string,
    playerId: string,
    clientSetId: string,
    totalReps: number,
  ): Promise<SetUploadBody & { statusCode: number }> {
    const res = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: playerId,
        game_id: SEED_GAME,
        total_reps: totalReps,
        duration_seconds: 30,
      },
    });
    return { ...(res.json() as SetUploadBody), statusCode: res.statusCode };
  }

  it("first set with zero reps is still a personal best", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Zero PB ${randomUUID().slice(0, 8)}`);
    const res = await postSet(player.device_token, player.player_profile_id, randomUUID(), 0);
    expect(res.statusCode).toBe(201);
    expect(res.personal_best).toEqual({ total_reps: 0, is_new_pb: true });
  });

  it("personal_best progresses and flags new PB", async () => {
    if (skip) {
      return;
    }
    const tag = randomUUID().slice(0, 8);
    const player = await claimTeen(`PB Player ${tag}`);
    const first = await postSet(player.device_token, player.player_profile_id, randomUUID(), 10);
    expect(first.statusCode).toBe(201);
    expect(first.personal_best).toEqual({ total_reps: 10, is_new_pb: true });
    expect(first.publish_status).toBe(first.status);

    const second = await postSet(player.device_token, player.player_profile_id, randomUUID(), 8);
    expect(second.statusCode).toBe(201);
    expect(second.personal_best).toEqual({ total_reps: 10, is_new_pb: false });

    const third = await postSet(player.device_token, player.player_profile_id, randomUUID(), 15);
    expect(third.personal_best).toEqual({ total_reps: 15, is_new_pb: true });
  });

  it("held set upload still ensures leaderboard alias row", async () => {
    if (skip) {
      return;
    }
    const kid = await claimUnder13(`Held Alias ${randomUUID().slice(0, 8)}`);
    const pool = getPool();
    const res = await postSet(kid.device_token, kid.player_profile_id, randomUUID(), 5);
    expect(res.statusCode).toBe(201);
    expect(res.publish_status).toBe("held_for_parent");
    const alias = await pool.query(
      `SELECT display_name FROM player_game_leaderboard_names
       WHERE player_profile_id = $1::uuid
       LIMIT 1`,
      [kid.player_profile_id],
    );
    expect(alias.rowCount).toBe(1);
  });

  it("held sets count toward personal best but not leaderboard publish", async () => {
    if (skip) {
      return;
    }
    const tag = randomUUID().slice(0, 8);
    const kid = await claimUnder13(`Held PB ${tag}`);
    const held = await postSet(kid.device_token, kid.player_profile_id, randomUUID(), 42);
    expect(held.statusCode).toBe(201);
    expect(held.publish_status).toBe("held_for_parent");
    expect(held.personal_best).toEqual({ total_reps: 42, is_new_pb: true });

    const pool = getPool();
    const pub = await pool.query<{ published: boolean }>(
      `SELECT sr.published_to_leaderboard AS published
       FROM set_records sr WHERE sr.client_set_id = $1::uuid`,
      [held.client_set_id],
    );
    expect(pub.rows[0]?.published).toBe(false);
  });

  it("streak counts UTC days, gaps break the run, same day counts once", async () => {
    if (skip) {
      return;
    }
    const tag = randomUUID().slice(0, 8);
    const player = await claimTeen(`Streak ${tag}`);
    const pool = getPool();

    const day0 = await postSet(player.device_token, player.player_profile_id, randomUUID(), 1);
    expect(day0.streak.consecutive_days).toBe(1);

    await postSet(player.device_token, player.player_profile_id, randomUUID(), 2);
    expect(
      (
        await postSet(player.device_token, player.player_profile_id, randomUUID(), 3)
      ).streak.consecutive_days,
    ).toBe(1);

    const gameRow = await pool.query<{ id: string }>(
      `SELECT id::text FROM games WHERE client_game_id = $1 LIMIT 1`,
      [SEED_GAME],
    );
    const gid = gameRow.rows[0]?.id;
    expect(gid).toBeTruthy();

    function utcNoonDaysAgo(daysAgo: number): string {
      const d = new Date();
      d.setUTCHours(12, 0, 0, 0);
      d.setUTCDate(d.getUTCDate() - daysAgo);
      return d.toISOString();
    }

    async function insertSetOnUtcDaysAgo(
      targetPlayerId: string,
      daysAgo: number,
      reps: number,
    ): Promise<void> {
      const iso = utcNoonDaysAgo(daysAgo);
      const session = await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id, started_at)
         VALUES ($1::uuid, $2::uuid, $3::timestamptz)
         RETURNING id::text`,
        [gid, targetPlayerId, iso],
      );
      await pool.query(
        `INSERT INTO set_records (client_set_id, game_session_id, rep_count, duration_seconds, uploaded_at)
         VALUES ($1::uuid, $2::uuid, $3, 30, $4::timestamptz)`,
        [randomUUID(), session.rows[0]?.id, reps, iso],
      );
    }

    const streakPlayer = await claimTeen(`Streak Chain ${tag}`);
    await insertSetOnUtcDaysAgo(streakPlayer.player_profile_id, 2, 4);
    await insertSetOnUtcDaysAgo(streakPlayer.player_profile_id, 1, 4);
    const chainEnd = await postSet(
      streakPlayer.device_token,
      streakPlayer.player_profile_id,
      randomUUID(),
      5,
    );
    expect(chainEnd.streak.consecutive_days).toBe(3);

    const gapPlayer = await claimTeen(`Streak Gap ${tag}`);
    await insertSetOnUtcDaysAgo(gapPlayer.player_profile_id, 4, 2);
    await insertSetOnUtcDaysAgo(gapPlayer.player_profile_id, 2, 2);
    const afterGap = await postSet(
      gapPlayer.device_token,
      gapPlayer.player_profile_id,
      randomUUID(),
      3,
    );
    expect(afterGap.streak.consecutive_days).toBe(1);
  });

  it("idempotent replay returns consistent stats", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Replay Stats ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const payload = {
      client_set_id: clientSetId,
      client_player_id: player.player_profile_id,
      game_id: SEED_GAME,
      total_reps: 7,
    };
    const auth = { authorization: `Bearer ${player.device_token}` };
    const first = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as SetUploadBody;

    const replay = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
    expect(replay.statusCode).toBe(200);
    const replayBody = replay.json() as SetUploadBody;
    expect(replayBody.personal_best).toEqual(firstBody.personal_best);
    expect(replayBody.streak).toEqual(firstBody.streak);
    expect(replayBody.publish_status).toEqual(firstBody.publish_status);
    expect(replayBody.personal_best.is_new_pb).toBe(true);
    expect(replayBody.idempotent).toBe(true);
  });

  it("leaderboard alias failure still returns 201 with saved status", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Alias Fail ${randomUUID().slice(0, 8)}`);
    const playerKey = player.player_profile_id.toLowerCase();
    simulateAliasFailureForPlayerIds.add(playerKey);
    try {
      const res = await postSet(player.device_token, player.player_profile_id, randomUUID(), 3);
      expect(res.statusCode).toBe(201);
      expect(res.publish_status).toBe("posted");
    } finally {
      simulateAliasFailureForPlayerIds.delete(playerKey);
    }
  });

  it("parallel different client_set_id posts both return 201", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Parallel Diff ${randomUUID().slice(0, 8)}`);
    const auth = { authorization: `Bearer ${player.device_token}` };
    const posts = await Promise.all(
      [randomUUID(), randomUUID()].map((clientSetId) =>
        app.inject({
          method: "POST",
          url: "/v1/sets",
          headers: auth,
          payload: {
            client_set_id: clientSetId,
            client_player_id: player.player_profile_id,
            game_id: SEED_GAME,
            total_reps: 4,
          },
        }),
      ),
    );
    for (const res of posts) {
      expect(res.statusCode).toBe(201);
    }
  });

  it("parallel same client_set_id race yields 201 and 200 replay", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Parallel Same ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const auth = { authorization: `Bearer ${player.device_token}` };
    const payload = {
      client_set_id: clientSetId,
      client_player_id: player.player_profile_id,
      game_id: SEED_GAME,
      total_reps: 6,
    };
    const posts = await Promise.all(
      Array.from({ length: 2 }, () =>
        app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload }),
      ),
    );
    const codes = posts.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 201]);
    const bodies = posts.map((r) => r.json() as SetUploadBody);
    expect(bodies[0]?.id).toBe(bodies[1]?.id);
  });

  it("null or non-object body returns 400 validation_error", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Bad Body ${randomUUID().slice(0, 8)}`);
    const auth = {
      authorization: `Bearer ${player.device_token}`,
      "content-type": "application/json",
    };
    for (const payload of ["null", '"not-json-object"', "[]"]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/sets",
        headers: auth,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });

  it("invalid total_reps and duration_seconds return 400 validation_error", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Bad Numbers ${randomUUID().slice(0, 8)}`);
    const auth = { authorization: `Bearer ${player.device_token}` };
    const base = {
      client_set_id: randomUUID(),
      client_player_id: player.player_profile_id,
      game_id: SEED_GAME,
    };
    for (const payload of [
      { ...base, total_reps: -1 },
      { ...base, total_reps: "12" },
      { ...base, total_reps: 2_147_483_648 },
      { ...base, total_reps: 1, duration_seconds: -5 },
      { ...base, total_reps: 1, duration_seconds: "sixty" },
      { ...base, total_reps: 1, duration_seconds: 200_000 },
    ]) {
      const res = await app.inject({ method: "POST", url: "/v1/sets", headers: auth, payload });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    }
  });
});