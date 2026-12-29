import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import type { DevicePrincipal } from "../src/auth/deviceToken.js";
import { upsertFeedReaction } from "../src/feed/reactions.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const SEED_GAME = "game-team-wed";
const TAUNT_A = "taunt_nice_hands";
const TAUNT_B = "taunt_wall_warrior";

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
     ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = true`,
    [playerId],
  );
}

describe("feed events and reactions (integration)", () => {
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
    const body = res.json() as {
      player_profile_id: string;
      household_id: string;
      device_token: string;
    };
    await enableLeaderboardForPlayer(getPool(), body.player_profile_id, body.household_id);
    return body;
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
      household_id: string;
      device_token: string;
      parent_approval_request_id: string;
    };
  }

  async function postSet(
    token: string,
    playerId: string,
    clientSetId: string,
    totalReps: number,
    gameId: string = SEED_GAME,
  ) {
    return app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: clientSetId,
        client_player_id: playerId,
        game_id: gameId,
        total_reps: totalReps,
        duration_seconds: 30,
      },
    });
  }

  async function createFixtureGame(tag: string): Promise<string> {
    const clientRef = `feed-game-${tag}`;
    await getPool().query(
      `INSERT INTO games (id, slug, title, published, client_game_id)
       VALUES ($1::uuid, $2, $3, true, $2)`,
      [randomUUID(), clientRef, `Feed Fixture ${tag}`],
    );
    return clientRef;
  }

  async function feedEventIdForClientSet(clientSetId: string): Promise<string> {
    const pool = getPool();
    const events = await pool.query<{ id: string }>(
      `SELECT fe.id::text FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    const eventId = events.rows[0]?.id;
    expect(eventId).toBeTruthy();
    return eventId!;
  }

  async function parentForHousehold(householdId: string): Promise<string> {
    const parentId = randomUUID();
    await getPool().query(
      `INSERT INTO parent_accounts (id, household_id, display_name)
       VALUES ($1::uuid, $2::uuid, 'Fixture Parent')`,
      [parentId, householdId],
    );
    return parentId;
  }

  it("posted set creates exactly one feed event", async () => {
    if (skip) return;
    const player = await claimTeen(`Feed Posted ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const upload = await postSet(player.device_token, player.player_profile_id, clientSetId, 12);
    expect(upload.statusCode).toBe(201);
    expect((upload.json() as { publish_status: string }).publish_status).toBe("posted");

    const pool = getPool();
    const events = await pool.query(
      `SELECT fe.id::text FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(events.rowCount).toBe(1);
  });

  it("held set creates no feed event", async () => {
    if (skip) return;
    const kid = await claimUnder13(`Feed Held ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const upload = await postSet(kid.device_token, kid.player_profile_id, clientSetId, 9);
    expect(upload.statusCode).toBe(201);
    expect((upload.json() as { publish_status: string }).publish_status).toBe("held_for_parent");

    const pool = getPool();
    const events = await pool.query(
      `SELECT 1 FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(events.rowCount).toBe(0);
  });

  it("parent approve creates one feed event per held set", async () => {
    if (skip) return;
    const kid = await claimUnder13(`Feed Approve ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    await postSet(kid.device_token, kid.player_profile_id, clientSetId, 11);
    const parentId = await parentForHousehold(kid.household_id);
    const approve = await app.inject({
      method: "POST",
      url: `/v1/parent/approvals/${kid.parent_approval_request_id}/approve`,
      headers: { authorization: `Bearer parent:${parentId}` },
    });
    expect(approve.statusCode).toBe(200);

    const pool = getPool();
    const events = await pool.query(
      `SELECT fe.id::text FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(events.rowCount).toBe(1);
  });

  it("set replay backfills a missing feed event once", async () => {
    if (skip) return;
    const player = await claimTeen(`Feed Backfill ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const first = await postSet(player.device_token, player.player_profile_id, clientSetId, 7);
    expect(first.statusCode).toBe(201);

    const pool = getPool();
    await pool.query(
      `DELETE FROM feed_events fe
       USING set_records sr
       WHERE fe.set_record_id = sr.id AND sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    const before = await pool.query(
      `SELECT COUNT(*)::int AS c FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(before.rows[0]?.c).toBe(0);

    const replay = await postSet(player.device_token, player.player_profile_id, clientSetId, 7);
    expect(replay.statusCode).toBe(200);

    const after = await pool.query(
      `SELECT COUNT(*)::int AS c FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(after.rows[0]?.c).toBe(1);
  });

  it("set replay does not duplicate feed events", async () => {
    if (skip) return;
    const player = await claimTeen(`Feed Replay ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const first = await postSet(player.device_token, player.player_profile_id, clientSetId, 6);
    expect(first.statusCode).toBe(201);
    const second = await postSet(player.device_token, player.player_profile_id, clientSetId, 6);
    expect(second.statusCode).toBe(200);

    const pool = getPool();
    const events = await pool.query(
      `SELECT COUNT(*)::int AS c FROM feed_events fe
       JOIN set_records sr ON sr.id = fe.set_record_id
       WHERE sr.client_set_id = $1::uuid`,
      [clientSetId],
    );
    expect(events.rows[0]?.c).toBe(1);
  });

  it("feed list is paginated and privacy-safe", async () => {
    if (skip) return;
    const tag = randomUUID().slice(0, 8);
    const gameRef = await createFixtureGame(tag);
    const a = await claimTeen(`Feed Page A ${tag}`);
    const b = await claimTeen(`Feed Page B ${tag}`);
    const setA = randomUUID();
    const setB = randomUUID();
    await postSet(a.device_token, a.player_profile_id, setA, 20, gameRef);
    await postSet(b.device_token, b.player_profile_id, setB, 21, gameRef);
    const eventA = await feedEventIdForClientSet(setA);
    const eventB = await feedEventIdForClientSet(setB);

    const page0 = await app.inject({
      method: "GET",
      url: `/v1/feed?game_id=${gameRef}&limit=1&offset=0`,
    });
    expect(page0.statusCode).toBe(200);
    const body0 = page0.json() as {
      pagination: { total: number; limit: number; offset: number };
      items: { id: string }[];
    };
    expect(body0.pagination.limit).toBe(1);
    expect(body0.pagination.total).toBe(2);
    expect(body0.items.length).toBe(1);
    expect([eventA, eventB]).toContain(body0.items[0]?.id);

    const page1 = await app.inject({
      method: "GET",
      url: `/v1/feed?game_id=${gameRef}&limit=1&offset=1`,
    });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as { items: { id: string }[] };
    expect(body1.items.length).toBe(1);
    expect([eventA, eventB]).toContain(body1.items[0]?.id);
    expect(body1.items[0]?.id).not.toBe(body0.items[0]?.id);

    expectNoPrivateIdentityFields(page0.json(), `Feed Page A ${tag}`);
    expectNoPrivateIdentityFields(page1.json());
  });

  it("excludes opted-out players from feed list", async () => {
    if (skip) return;
    const visible = await claimTeen(`Feed Visible ${randomUUID().slice(0, 8)}`);
    const hidden = await claimTeen(`Feed Hidden ${randomUUID().slice(0, 8)}`);
    const pool = getPool();
    await pool.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       VALUES ($1::uuid, false)
       ON CONFLICT (player_profile_id) DO UPDATE SET show_on_leaderboard = false`,
      [hidden.player_profile_id],
    );

    const marker = randomUUID();
    await postSet(hidden.device_token, hidden.player_profile_id, marker, 99);
    await postSet(visible.device_token, visible.player_profile_id, randomUUID(), 8);

    const list = await app.inject({
      method: "GET",
      url: `/v1/feed?game_id=${SEED_GAME}&limit=50`,
    });
    expect(list.statusCode).toBe(200);
    const text = JSON.stringify(list.json());
    const hiddenSet = await pool.query(`SELECT id::text FROM set_records WHERE client_set_id = $1::uuid`, [
      marker,
    ]);
    const hiddenEvent = await pool.query(
      `SELECT id::text FROM feed_events WHERE set_record_id = $1::uuid`,
      [hiddenSet.rows[0]?.id],
    );
    if (hiddenEvent.rows[0]?.id) {
      expect(text).not.toContain(hiddenEvent.rows[0].id);
    }
  });

  it("reaction without token returns 401", async () => {
    if (skip) return;
    const player = await claimTeen(`Feed 401 ${randomUUID().slice(0, 8)}`);
    await postSet(player.device_token, player.player_profile_id, randomUUID(), 5);
    const list = await app.inject({ method: "GET", url: `/v1/feed?game_id=${SEED_GAME}&limit=1` });
    const eventId = (list.json() as { items: { id: string }[] }).items[0]?.id;
    expect(eventId).toBeTruthy();

    const res = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      payload: { reaction_key: TAUNT_A },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects unknown key, free text, and numeric reaction_key with 400", async () => {
    if (skip) return;
    const player = await claimTeen(`Feed 400 ${randomUUID().slice(0, 8)}`);
    await postSet(player.device_token, player.player_profile_id, randomUUID(), 5);
    const list = await app.inject({ method: "GET", url: `/v1/feed?game_id=${SEED_GAME}&limit=1` });
    const eventId = (list.json() as { items: { id: string }[] }).items[0]?.id;
    const auth = { authorization: `Bearer ${player.device_token}` };

    const unknown = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: auth,
      payload: { reaction_key: "not_a_taunt" },
    });
    expect(unknown.statusCode).toBe(400);

    const extra = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: auth,
      payload: { reaction_key: TAUNT_A, message: "hi" },
    });
    expect(extra.statusCode).toBe(400);

    const numeric = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: auth,
      payload: { reaction_key: 7 },
    });
    expect(numeric.statusCode).toBe(400);
  });

  it("reaction on non-public held event returns 404", async () => {
    if (skip) return;
    const pool = getPool();
    const kid = await claimUnder13(`Feed Held React ${randomUUID().slice(0, 8)}`);
    const clientSetId = randomUUID();
    const upload = await postSet(kid.device_token, kid.player_profile_id, clientSetId, 4);
    expect(upload.statusCode).toBe(201);
    const setRow = await pool.query<{ id: string }>(
      `SELECT id::text FROM set_records WHERE client_set_id = $1::uuid`,
      [clientSetId],
    );
    const setId = setRow.rows[0]?.id;
    const eventId = randomUUID();
    await pool.query(
      `INSERT INTO feed_events (id, player_profile_id, event_type, payload, set_record_id)
       VALUES ($1::uuid, $2::uuid, 'set_posted', '{}'::jsonb, $3::uuid)`,
      [eventId, kid.player_profile_id, setId],
    );

    const reactor = await claimTeen(`Feed Reactor ${randomUUID().slice(0, 8)}`);
    const res = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: { authorization: `Bearer ${reactor.device_token}` },
      payload: { reaction_key: TAUNT_A },
    });
    expect(res.statusCode).toBe(404);
    expectNoPrivateIdentityFields(res.json());
  });

  it("upsert reaction counts per key are correct", async () => {
    if (skip) return;
    const tag = randomUUID().slice(0, 8);
    const gameRef = await createFixtureGame(tag);
    const owner = await claimTeen(`Feed Owner ${tag}`);
    const r1 = await claimTeen(`Feed R1 ${tag}`);
    const r2 = await claimTeen(`Feed R2 ${tag}`);
    const clientSetId = randomUUID();
    await postSet(owner.device_token, owner.player_profile_id, clientSetId, 14, gameRef);
    const eventId = await feedEventIdForClientSet(clientSetId);

    const first = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: { authorization: `Bearer ${r1.device_token}` },
      payload: { reaction_key: TAUNT_A },
    });
    expect(first.statusCode).toBe(201);
    expect((first.json() as { reaction_counts: Record<string, number> }).reaction_counts[TAUNT_A]).toBe(1);

    await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: { authorization: `Bearer ${r2.device_token}` },
      payload: { reaction_key: TAUNT_A },
    });
    const secondKey = await app.inject({
      method: "POST",
      url: `/v1/feed/${eventId}/reactions`,
      headers: { authorization: `Bearer ${r1.device_token}` },
      payload: { reaction_key: TAUNT_B },
    });
    expect(secondKey.statusCode).toBe(201);
    const counts = (secondKey.json() as { reaction_counts: Record<string, number> }).reaction_counts;
    expect(counts[TAUNT_A]).toBe(2);
    expect(counts[TAUNT_B]).toBe(1);

    const feedAgain = await app.inject({
      method: "GET",
      url: `/v1/feed?game_id=${gameRef}&limit=50`,
    });
    const items = (feedAgain.json() as { items: { id: string; reaction_counts: Record<string, number> }[] })
      .items;
    const item = items.find((row) => row.id === eventId);
    expect(item).toBeTruthy();
    expect(item?.reaction_counts[TAUNT_A]).toBe(2);
    expectNoPrivateIdentityFields(secondKey.json());
  });

  it("double handler run leaves one reaction and stable counts (stale takeover)", async () => {
    if (skip) return;
    const owner = await claimTeen(`Feed Double ${randomUUID().slice(0, 8)}`);
    const reactor = await claimTeen(`Feed Double R ${randomUUID().slice(0, 8)}`);
    await postSet(owner.device_token, owner.player_profile_id, randomUUID(), 3);
    const list = await app.inject({ method: "GET", url: `/v1/feed?game_id=${SEED_GAME}&limit=1` });
    const eventId = (list.json() as { items: { id: string }[] }).items[0]?.id;

    const pool = getPool();
    const principal: DevicePrincipal = {
      credentialId: randomUUID(),
      householdId: reactor.household_id,
      playerProfileId: reactor.player_profile_id,
    };

    const first = await upsertFeedReaction(pool, principal, eventId, TAUNT_A);
    const second = await upsertFeedReaction(pool, principal, eventId, TAUNT_A);
    expect(second.id).toBe(first.id);
    expect(second.reaction_counts[TAUNT_A]).toBe(1);

    const rows = await pool.query(
      `SELECT COUNT(*)::int AS c FROM feed_reactions
       WHERE feed_event_id = $1::uuid AND reactor_player_profile_id = $2::uuid AND reaction_key = $3`,
      [eventId, reactor.player_profile_id, TAUNT_A],
    );
    expect(rows.rows[0]?.c).toBe(1);
  });
});