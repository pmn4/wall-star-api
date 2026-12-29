import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { responsePayloadContainsSecrets } from "../src/middleware/idempotencySecrets.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

function idemKey(): string {
  return randomUUID().replace(/-/g, "");
}

async function claimTeen(app: Awaited<ReturnType<typeof buildApp>>, displayName: string) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/onboarding/claim",
    payload: { display_name: displayName, age_band: "teen" },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { player_profile_id: string; household_id: string; device_token: string };
}

async function cacheRowCount(pool: ReturnType<typeof getPool>, keyHeader: string): Promise<number> {
  const result = await pool.query(
    `SELECT response_body::text AS body FROM idempotency_keys WHERE idempotency_key = $1`,
    [keyHeader],
  );
  for (const row of result.rows) {
    const body = row.body as string;
    expect(body).not.toMatch(/wst_[A-Za-z0-9_-]{10,}/);
    expect(responsePayloadContainsSecrets(JSON.parse(body) as unknown)).toBe(false);
  }
  return result.rowCount ?? 0;
}

describe("header idempotency cache (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
  });

  it("never caches POST /v1/onboarding/claim even when Idempotency-Key is sent", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const key = idemKey();
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      headers: { "idempotency-key": key },
      payload: { display_name: "Test Claim No Cache", age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { device_token: string }).device_token.startsWith("wst_")).toBe(true);
    expect(await cacheRowCount(pool, key)).toBe(0);
  });

  it("never caches POST /v1/invites (invite create) when Idempotency-Key is sent", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const key = idemKey();
    const res = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: { "idempotency-key": key },
      payload: { game_id: "game-team-wed", community_id: "a1111111-1111-4111-8111-111111111111" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["idempotency-replayed"]).toBeUndefined();
    expect(await cacheRowCount(pool, key)).toBe(0);
  });

  it("POST /v1/sets dedupes on client_set_id when Idempotency-Key is omitted", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const claimed = await claimTeen(app, "Test Sets No Header");
    const clientSetId = randomUUID();
    const payload = {
      client_set_id: clientSetId,
      client_player_id: claimed.player_profile_id,
      game_id: "game-team-wed",
      total_reps: 7,
      duration_seconds: 20,
    };
    const auth = { authorization: `Bearer ${claimed.device_token}` };

    const first = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: auth,
      payload,
    });
    expect(first.statusCode).toBe(201);
    const createdId = (first.json() as { id: string }).id;

    const second = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: auth,
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { id: string }).id).toBe(createdId);
    expect(second.headers["idempotency-replayed"]).toBeUndefined();
    expect(await cacheRowCount(pool, clientSetId)).toBe(0);

    const rows = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM set_records WHERE client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(rows.rows[0]?.c).toBe(1);
  });

  it("replays when JSON keys are reordered but content matches (POST /v1/sets)", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const claimed = await claimTeen(app, "Test Sets Key Order");
    const clientSetId = randomUUID();
    const key = idemKey();
    const authHeaders = {
      authorization: `Bearer ${claimed.device_token}`,
      "idempotency-key": key,
      "content-type": "application/json",
    };

    const first = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: authHeaders,
      payload: `{"client_set_id":"${clientSetId}","client_player_id":"${claimed.player_profile_id}","game_id":"game-team-wed","total_reps":7,"duration_seconds":20}`,
    });
    expect(first.statusCode).toBe(201);
    const createdId = (first.json() as { id: string }).id;

    const reordered = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: authHeaders,
      payload: `{"duration_seconds":20,"game_id":"game-team-wed","total_reps":7,"client_player_id":"${claimed.player_profile_id}","client_set_id":"${clientSetId}"}`,
    });
    expect(reordered.statusCode).toBeGreaterThanOrEqual(200);
    expect(reordered.statusCode).toBeLessThan(300);
    expect(reordered.headers["idempotency-replayed"]).toBe("true");
    expect((reordered.json() as { id: string }).id).toBe(createdId);

    const rows = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM set_records WHERE client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(rows.rows[0]?.c).toBe(1);
  });

  describe("POST /v1/feed/:eventId/reactions (allowlisted)", () => {
    const TAUNT = "taunt_keep_going";
    const TAUNT_ALT = "taunt_nice_hands";

    async function enablePublicFeedPlayer(playerProfileId: string, householdId: string): Promise<void> {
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
    }

    async function seedVisibleFeedEvent(playerProfileId: string): Promise<string> {
      const pool = getPool();
      const gameRow = await pool.query<{ id: string }>(
        `SELECT id::text FROM games WHERE client_game_id = $1 LIMIT 1`,
        ["game-team-wed"],
      );
      const gameId = gameRow.rows[0]?.id;
      if (!gameId) {
        throw new Error("seed game missing");
      }
      const session = await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id)
         VALUES ($1::uuid, $2::uuid) RETURNING id::text`,
        [gameId, playerProfileId],
      );
      const clientSetId = randomUUID();
      const setRow = await pool.query<{ id: string }>(
        `INSERT INTO set_records (client_set_id, game_session_id, rep_count, duration_seconds, published_to_leaderboard)
         VALUES ($1::uuid, $2::uuid, 5, 30, true) RETURNING id::text`,
        [clientSetId, session.rows[0]?.id],
      );
      const setId = setRow.rows[0]?.id;
      const eventId = randomUUID();
      await pool.query(
        `INSERT INTO feed_events (id, player_profile_id, event_type, payload, set_record_id)
         VALUES ($1::uuid, $2::uuid, 'set_posted', $3::jsonb, $4::uuid)`,
        [
          eventId,
          playerProfileId,
          JSON.stringify({ game_id: gameId, rep_count: 5, client_set_id: clientSetId }),
          setId,
        ],
      );
      return eventId;
    }

    it("replays only for the authenticated principal", async () => {
      if (skip) {
        return;
      }
      const playerA = await claimTeen(app, "Test Feed Idem A");
      const playerB = await claimTeen(app, "Test Feed Idem B");
      await enablePublicFeedPlayer(playerA.player_profile_id, playerA.household_id);
      await enablePublicFeedPlayer(playerB.player_profile_id, playerB.household_id);
      const eventId = await seedVisibleFeedEvent(playerA.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: TAUNT };

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${playerA.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(first.statusCode).toBe(201);
      const created = first.json() as { id: string; reaction_key: string };
      expect(created.reaction_key).toBe(TAUNT);

      const replayA = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${playerA.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(replayA.statusCode).toBe(201);
      expect(replayA.headers["idempotency-replayed"]).toBe("true");
      expect((replayA.json() as { id: string }).id).toBe(created.id);

      const noAuth = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { "idempotency-key": key },
        payload: body,
      });
      expect(noAuth.statusCode).toBe(401);

      const foreign = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${playerB.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(foreign.statusCode).toBe(201);
      expect(foreign.headers["idempotency-replayed"]).toBeUndefined();
      expect((foreign.json() as { id: string }).id).not.toBe(created.id);
    });

    it("returns 401 for revoked device token before replay", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Revoked");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const eventId = await seedVisibleFeedEvent(player.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: TAUNT };

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(first.statusCode).toBe(201);

      await getPool().query(`UPDATE device_credentials SET revoked_at = now() WHERE player_profile_id = $1::uuid`, [
        player.player_profile_id,
      ]);

      const replay = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(replay.statusCode).toBe(401);
      expect(replay.headers["idempotency-replayed"]).toBeUndefined();
    });

    it("runs the handler once under 8 concurrent first requests", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Concurrent");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const eventId = await seedVisibleFeedEvent(player.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: TAUNT };

      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          app.inject({
            method: "POST",
            url: `/v1/feed/${eventId}/reactions`,
            headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
            payload: body,
          }),
        ),
      );

      for (const res of responses) {
        expect(res.statusCode).toBe(201);
      }
      const ids = responses.map((r) => (r.json() as { id: string }).id);
      expect(new Set(ids).size).toBe(1);

      const pool = getPool();
      const reactions = await pool.query(
        `SELECT id::text FROM feed_reactions
         WHERE feed_event_id = $1::uuid AND reactor_player_profile_id = $2::uuid AND reaction_key = $3`,
        [eventId, player.player_profile_id, TAUNT],
      );
      expect(reactions.rowCount).toBe(1);

      const replayCount = responses.filter((r) => r.headers["idempotency-replayed"] === "true").length;
      expect(replayCount).toBe(7);
    });

    it("re-runs the handler after the cache row expires", async () => {
      if (skip) {
        return;
      }
      const pool = getPool();
      const player = await claimTeen(app, "Test Feed Expired");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const eventId = await seedVisibleFeedEvent(player.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: TAUNT };

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(first.statusCode).toBe(201);

      await pool.query(
        `UPDATE idempotency_keys
         SET expires_at = now() - interval '1 minute'
         WHERE idempotency_key = $1`,
        [key],
      );

      const second = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(second.statusCode).toBe(201);
      expect(second.headers["idempotency-replayed"]).toBeUndefined();

      const row = await pool.query<{ expires_at: Date }>(
        `SELECT expires_at FROM idempotency_keys WHERE idempotency_key = $1`,
        [key],
      );
      expect(row.rows[0]?.expires_at.getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it("returns JSON validation errors for invalid eventId without double-send", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Bad Event");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const key = idemKey();

      const res = await app.inject({
        method: "POST",
        url: "/v1/feed/not-a-uuid/reactions",
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: TAUNT },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe("validation_error");
    });

    it("returns JSON not_found for missing feed event and allows a fresh retry", async () => {
      if (skip) {
        return;
      }
      const pool = getPool();
      const player = await claimTeen(app, "Test Feed Not Found");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const missingEventId = randomUUID();
      const key = idemKey();

      const missing = await app.inject({
        method: "POST",
        url: `/v1/feed/${missingEventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: TAUNT },
      });
      expect(missing.statusCode).toBe(404);
      expect((missing.json() as { code: string }).code).toBe("not_found");

      const eventId = await seedVisibleFeedEvent(player.player_profile_id);
      const retry = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: TAUNT },
      });
      expect(retry.statusCode).toBe(201);
      expect(retry.headers["idempotency-replayed"]).toBeUndefined();
      const cached = await pool.query<{ response_status: number }>(
        `SELECT response_status FROM idempotency_keys WHERE idempotency_key = $1`,
        [key],
      );
      expect(cached.rows[0]?.response_status).toBe(201);
    });

    it("returns 422 when the same key is reused with a different body", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Body Mismatch");
      await enablePublicFeedPlayer(player.player_profile_id, player.household_id);
      const eventId = await seedVisibleFeedEvent(player.player_profile_id);
      const key = idemKey();

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: TAUNT },
      });
      expect(first.statusCode).toBe(201);

      const mismatch = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: TAUNT_ALT },
      });
      expect(mismatch.statusCode).toBe(422);
      expect((mismatch.json() as { code: string }).code).toBe("idempotency_conflict");
    });
  });

  describe("POST /v1/parent/approvals/:requestId/approve", () => {
    async function parentForHousehold(householdId: string): Promise<string> {
      const parentId = randomUUID();
      await getPool().query(
        `INSERT INTO parent_accounts (id, household_id, display_name)
         VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
        [parentId, householdId],
      );
      return parentId;
    }

    it("does not write cache rows; replay without auth returns 401; foreign parent gets 403", async () => {
      if (skip) {
        return;
      }
      const pool = getPool();
      const claim = await claimUnder13ForApprove(app);
      const parentId = await parentForHousehold(claim.household_id);
      const foreignHousehold = (await claimTeen(app, "Other Household")).household_id;
      const foreignParentId = await parentForHousehold(foreignHousehold);
      const key = idemKey();

      const seeded = await pool.query(
        `INSERT INTO idempotency_keys (
           principal_id, route, idempotency_key, body_hash,
           response_status, response_body, expires_at, owner_token, reserved_at
         ) VALUES ($1, $2, $3, $4, 200, $5::jsonb, now() + interval '1 hour', $6, now())`,
        [
          parentId,
          "POST /v1/parent/approvals/:requestId/approve",
          key,
          "legacy-hash",
          JSON.stringify({ status: "approved", player_profile_id: claim.household_id }),
          `parent-seed-owner-${key}`,
        ],
      );
      expect(seeded.rowCount).toBe(1);

      const noAuth = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { "idempotency-key": key },
      });
      expect(noAuth.statusCode).toBe(401);
      expect(noAuth.headers["idempotency-replayed"]).toBeUndefined();

      const foreign = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { authorization: `Bearer parent:${foreignParentId}`, "idempotency-key": key },
      });
      expect(foreign.statusCode).toBe(403);
      expect(foreign.headers["idempotency-replayed"]).toBeUndefined();

      const legit = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { authorization: `Bearer parent:${parentId}`, "idempotency-key": key },
      });
      expect(legit.statusCode).toBe(200);
      expect(legit.headers["idempotency-replayed"]).toBeUndefined();
      expect(await cacheRowCount(pool, key)).toBe(1);
    });

    it("returns 401 for unknown parent token (rotated away)", async () => {
      if (skip) {
        return;
      }
      const claim = await claimUnder13ForApprove(app);
      const parentId = randomUUID();
      const key = idemKey();
      await getPool().query(
        `INSERT INTO parent_accounts (id, household_id, display_name)
         VALUES ($1::uuid, $2::uuid, 'Once Parent')`,
        [parentId, claim.household_id],
      );

      const first = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { authorization: `Bearer parent:${parentId}`, "idempotency-key": key },
      });
      expect(first.statusCode).toBe(200);

      await getPool().query(`DELETE FROM parent_accounts WHERE id = $1::uuid`, [parentId]);

      const replay = await app.inject({
        method: "POST",
        url: `/v1/parent/approvals/${claim.parent_approval_request_id}/approve`,
        headers: { authorization: `Bearer parent:${parentId}`, "idempotency-key": key },
      });
      expect(replay.statusCode).toBe(401);
      expect(replay.headers["idempotency-replayed"]).toBeUndefined();
    });
  });
});

async function claimUnder13ForApprove(app: Awaited<ReturnType<typeof buildApp>>) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/onboarding/claim",
    payload: { display_name: "Test Parent Approve Idem", age_band: "under13" },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as {
    household_id: string;
    parent_approval_request_id: string;
    device_token: string;
  };
}