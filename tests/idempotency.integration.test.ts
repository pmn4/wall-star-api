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
      payload: { code: "WOLVES26" },
    });
    expect(res.statusCode).toBe(501);
    expect(await cacheRowCount(pool, key)).toBe(0);
  });

  it("POST /v1/sets ignores Idempotency-Key for header replay and dedupes on client_set_id only", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const claimed = await claimTeen(app, "Test Sets Header Ignore");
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
      headers: { ...auth, "idempotency-key": clientSetId },
      payload,
    });
    expect(first.statusCode).toBe(201);
    expect(await cacheRowCount(pool, clientSetId)).toBe(0);

    const second = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { ...auth, "idempotency-key": clientSetId },
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { idempotent: boolean }).idempotent).toBe(true);
    expect(await cacheRowCount(pool, clientSetId)).toBe(0);
  });

  describe("POST /v1/feed/:eventId/reactions (allowlisted)", () => {
    async function seedFeedEvent(playerProfileId: string): Promise<string> {
      const pool = getPool();
      const eventId = randomUUID();
      await pool.query(
        `INSERT INTO feed_events (id, player_profile_id, event_type, payload)
         VALUES ($1::uuid, $2::uuid, 'set_posted', '{}'::jsonb)`,
        [eventId, playerProfileId],
      );
      return eventId;
    }

    it("replays only for the authenticated principal", async () => {
      if (skip) {
        return;
      }
      const playerA = await claimTeen(app, "Test Feed Idem A");
      const playerB = await claimTeen(app, "Test Feed Idem B");
      const eventId = await seedFeedEvent(playerA.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: "cheer" };

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${playerA.device_token}`, "idempotency-key": key },
        payload: body,
      });
      expect(first.statusCode).toBe(201);
      const created = first.json() as { id: string; reactor_player_profile_id: string };
      expect(created.reactor_player_profile_id).toBe(playerA.player_profile_id);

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
      expect((foreign.json() as { reactor_player_profile_id: string }).reactor_player_profile_id).toBe(
        playerB.player_profile_id,
      );
    });

    it("returns 401 for revoked device token before replay", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Revoked");
      const eventId = await seedFeedEvent(player.player_profile_id);
      const key = idemKey();
      const body = { reaction_key: "fire" };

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

    it("treats JSON key order as equivalent for body hash", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Key Order");
      const eventId = await seedFeedEvent(player.player_profile_id);
      const key = idemKey();

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: "wave", extra: { b: 2, a: 1 } },
      });
      expect(first.statusCode).toBe(201);

      const replay = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { extra: { a: 1, b: 2 }, reaction_key: "wave" },
      });
      expect(replay.statusCode).toBe(201);
      expect(replay.headers["idempotency-replayed"]).toBe("true");
    });

    it("returns 422 when the same key is reused with a different body", async () => {
      if (skip) {
        return;
      }
      const player = await claimTeen(app, "Test Feed Body Mismatch");
      const eventId = await seedFeedEvent(player.player_profile_id);
      const key = idemKey();

      const first = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: "one" },
      });
      expect(first.statusCode).toBe(201);

      const mismatch = await app.inject({
        method: "POST",
        url: `/v1/feed/${eventId}/reactions`,
        headers: { authorization: `Bearer ${player.device_token}`, "idempotency-key": key },
        payload: { reaction_key: "two" },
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
           response_status, response_body, expires_at
         ) VALUES ($1, $2, $3, $4, 200, $5::jsonb, now() + interval '1 hour')`,
        [
          parentId,
          "POST /v1/parent/approvals/:requestId/approve",
          key,
          "legacy-hash",
          JSON.stringify({ status: "approved", player_profile_id: claim.household_id }),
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