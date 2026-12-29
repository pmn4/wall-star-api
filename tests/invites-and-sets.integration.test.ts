import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { checkDatabase } from "../src/db.js";

const dbReady = async (): Promise<boolean> => {
  try {
    return await checkDatabase();
  } catch {
    return false;
  }
};

describe("invite + set routes (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await dbReady());
  });

  afterAll(async () => {
    await app.close();
  });

  it("resolves WOLVES26 invite for iOS-shaped JSON", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "GET",
      url: "/v1/invites/resolve/WOLVES26",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { invite: Record<string, unknown> };
    expect(body.invite.code).toBe("WOLVES26");
    expect(body.invite.game_id).toBe("game-team-wed");
    expect(body.invite.status).toBe("pending");
  });

  it("returns invite_expired for OLDCHALL", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "GET",
      url: "/v1/invites/resolve/OLDCHALL",
    });
    expect(res.statusCode).toBe(410);
    const body = res.json() as { code: string };
    expect(body.code).toBe("invite_expired");
  });

  it("accepts idempotent POST /v1/sets with device token", async () => {
    if (skip) {
      return;
    }
    const claim = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: {
        display_name: "Test Idempotent Sets",
        age_band: "teen",
      },
    });
    expect(claim.statusCode).toBe(201);
    const claimed = claim.json() as { player_profile_id: string; device_token: string };

    const clientSetId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const payload = {
      client_set_id: clientSetId,
      client_player_id: claimed.player_profile_id,
      game_id: "game-team-wed",
      mode: "lockedIn",
      total_reps: 12,
      duration_seconds: 45,
    };
    const auth = { authorization: `Bearer ${claimed.device_token}` };
    const first = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { ...auth, "idempotency-key": clientSetId },
      payload,
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: "/v1/sets",
      headers: { ...auth, "idempotency-key": clientSetId },
      payload,
    });
    expect(second.statusCode).toBe(200);
    const body = second.json() as { idempotent: boolean; status: string };
    expect(body.idempotent).toBe(true);
    expect(body.status).toBe("posted");
  });
});