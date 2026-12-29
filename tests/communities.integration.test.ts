import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const WOLVES_SLUG = "wolves";
const SEED_GAME = "game-team-wed";
const SECRET_CLAIM_NAME = "Community Secret Claim Name";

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

describe("communities (integration)", () => {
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

  async function claimTeen(displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: displayName, age_band: "teen" },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
  }

  async function postPublishedSet(token: string, playerId: string, reps: number): Promise<void> {
    const setRes = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: playerId,
        game_id: SEED_GAME,
        total_reps: reps,
        duration_seconds: 45,
      },
    });
    expect(setRes.statusCode).toBe(201);
    expect((setRes.json() as { status: string }).status).toBe("posted");
  }

  it("join and leave require device auth (401)", async () => {
    if (skip) {
      return;
    }
    const join = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
    });
    expect(join.statusCode).toBe(401);
    expect((join.json() as { code: string }).code).toBe("unauthorized");

    const leave = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
    });
    expect(leave.statusCode).toBe(401);
    expectNoPrivateIdentityFields(join.json());
    expectNoPrivateIdentityFields(leave.json());
  });

  it("join is idempotent and leave returns not_a_member when already gone", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen(`Join Idempotent ${randomUUID().slice(0, 8)}`);
    const join1 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(join1.statusCode).toBe(200);
    const body1 = join1.json() as { community_id: string; status: string; joined_at: string };
    expect(body1.status).toBe("member");
    expect(body1.joined_at).toBeTruthy();

    const join2 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(join2.statusCode).toBe(200);
    expect((join2.json() as { status: string }).status).toBe("member");

    const leave1 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(leave1.statusCode).toBe(200);
    expect((leave1.json() as { status: string }).status).toBe("left");

    const leave2 = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/leave`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(leave2.statusCode).toBe(200);
    expect((leave2.json() as { status: string }).status).toBe("not_a_member");

    expectNoPrivateIdentityFields(join1.json());
    expectNoPrivateIdentityFields(join2.json());
    expectNoPrivateIdentityFields(leave1.json());
    expectNoPrivateIdentityFields(leave2.json());
  });

  it("excludes opted-out and held-set players from visible counts and alias-only members", async () => {
    if (skip) {
      return;
    }
    const visible = await claimTeen(SECRET_CLAIM_NAME);
    await enableLeaderboardForPlayer(pool, visible.player_profile_id, visible.household_id);
    const markerReps = 62_000 + Math.floor(Math.random() * 1000);
    await postPublishedSet(visible.device_token, visible.player_profile_id, markerReps);

    const joinVisible = await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${visible.device_token}` },
    });
    expect(joinVisible.statusCode).toBe(200);

    const optOut = await claimTeen("Opt Out Community Kid");
    await enableLeaderboardForPlayer(pool, optOut.player_profile_id, optOut.household_id);
    await postPublishedSet(optOut.device_token, optOut.player_profile_id, markerReps + 1);
    await pool.query(
      `UPDATE parent_settings SET leaderboard_opt_in = false WHERE household_id = $1::uuid`,
      [optOut.household_id],
    );
    await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${optOut.device_token}` },
    });

    const held = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: "Held Set Community Kid", age_band: "under13" },
    });
    expect(held.statusCode).toBe(201);
    const heldKid = held.json() as {
      player_profile_id: string;
      device_token: string;
      household_id: string;
    };
    await enableLeaderboardForPlayer(pool, heldKid.player_profile_id, heldKid.household_id);
    const heldSet = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { authorization: `Bearer ${heldKid.device_token}` },
      payload: {
        client_set_id: randomUUID(),
        client_player_id: heldKid.player_profile_id,
        game_id: SEED_GAME,
        total_reps: markerReps + 2,
      },
    });
    expect(heldSet.statusCode).toBe(201);
    expect((heldSet.json() as { status: string }).status).toBe("held_for_parent");
    await app.inject({
      method: "POST",
      url: `/v1/communities/${WOLVES_SLUG}/join`,
      headers: { authorization: `Bearer ${heldKid.device_token}` },
    });

    const detail = await app.inject({
      method: "GET",
      url: `/v1/communities/${WOLVES_SLUG}`,
    });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as {
      community: {
        visible_member_count: number;
        members: { leaderboard_display_name: string }[];
        current_leader: { leaderboard_display_name: string; rep_count: number } | null;
      };
    };
    expect(detailBody.community.members.some((m) => m.leaderboard_display_name === SECRET_CLAIM_NAME)).toBe(
      false,
    );
    expect(detailBody.community.members.length).toBeGreaterThanOrEqual(1);
    expect(detailBody.community.current_leader?.rep_count).toBe(markerReps);
    expect(detailBody.community.visible_member_count).toBeGreaterThanOrEqual(1);
    expect(detailBody.community.visible_member_count).toBe(detailBody.community.members.length);

    const list = await app.inject({
      method: "GET",
      url: "/v1/communities",
    });
    expect(list.statusCode).toBe(200);
    const wolves = (list.json() as { communities: { slug: string; visible_member_count: number }[] }).communities.find(
      (c) => c.slug === WOLVES_SLUG,
    );
    expect(wolves?.visible_member_count).toBeGreaterThanOrEqual(1);

    expectNoPrivateIdentityFields(detailBody, SECRET_CLAIM_NAME);
    expectNoPrivateIdentityFields(list.json(), SECRET_CLAIM_NAME);
  });

  it("rate-limits squad join when enabled in test", async () => {
    if (skip) {
      return;
    }
    const prevEnable = process.env.ENABLE_RATE_LIMITS_IN_TEST;
    const prevMax = process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX;
    process.env.ENABLE_RATE_LIMITS_IN_TEST = "1";
    process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX = "2";
    vi.resetModules();
    const { buildApp: buildFresh } = await import("../src/app.js");
    const limitedApp = await buildFresh();

    try {
      const player = await claimTeen(`Rate Limited ${randomUUID().slice(0, 8)}`);
      for (let i = 0; i < 2; i++) {
        const ok = await limitedApp.inject({
          method: "POST",
          url: `/v1/communities/${WOLVES_SLUG}/join`,
          headers: { authorization: `Bearer ${player.device_token}` },
        });
        expect(ok.statusCode).toBe(200);
      }
      const limited = await limitedApp.inject({
        method: "POST",
        url: `/v1/communities/${WOLVES_SLUG}/join`,
        headers: { authorization: `Bearer ${player.device_token}` },
      });
      expect(limited.statusCode).toBe(429);
      expect((limited.json() as { code: string }).code).toBe("rate_limited");
    } finally {
      await limitedApp.close();
      if (prevEnable === undefined) {
        delete process.env.ENABLE_RATE_LIMITS_IN_TEST;
      } else {
        process.env.ENABLE_RATE_LIMITS_IN_TEST = prevEnable;
      }
      if (prevMax === undefined) {
        delete process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX;
      } else {
        process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX = prevMax;
      }
      vi.resetModules();
    }
  });
});