import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { getPool } from "../src/db.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const ROUTINE_WALL_BALL_ID = "c3333333-3333-4333-8333-333333333333";

type RoutineSetGoal =
  | { type: "for_time"; reps: number }
  | { type: "max_reps"; duration_seconds: number }
  | { type: "streak"; target: number };

function setPayload(
  hand: string,
  goal: RoutineSetGoal,
  style?: string,
): Record<string, unknown> {
  return { hand, ...(style !== undefined ? { style } : {}), goal };
}

describe("player private routines (integration)", () => {
  let skip = true;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    await app.close();
  });

  async function claimTeen(name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/onboarding/claim",
      payload: { display_name: name, age_band: "teen", device_install_id: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { player_profile_id: string; device_token: string };
  }

  async function createRoutine(
    token: string,
    name: string,
    sets: Record<string, unknown>[],
  ): Promise<{ id: string; sets: { id: string; position: number }[] }> {
    const res = await app.inject({
      method: "POST",
      url: "/v1/routines",
      headers: { authorization: `Bearer ${token}` },
      payload: { name, sets },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      routine: { id: string; name: string; owner: string; sets: { id: string; position: number }[] };
    };
    expect(body.routine.owner).toBe("me");
    expect(body.routine.name).toBe(name);
    return { id: body.routine.id, sets: body.routine.sets };
  }

  it("POST requires device token", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/routines",
      payload: { name: "X", sets: [setPayload("right", { type: "for_time", reps: 10 })] },
    });
    expect(res.statusCode).toBe(401);
  });

  it("validates routine bounds and goal fields", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo");
    const auth = { authorization: `Bearer ${player.device_token}` };
    const oneSet = [setPayload("right", { type: "for_time", reps: 10 })];

    const cases: Array<{ payload: Record<string, unknown>; fieldHint: string }> = [
      { payload: { name: "", sets: oneSet }, fieldHint: "name" },
      { payload: { name: "a".repeat(31), sets: oneSet }, fieldHint: "name" },
      { payload: { name: "Ok", sets: [] }, fieldHint: "sets" },
      {
        payload: {
          name: "Ok",
          sets: Array.from({ length: 13 }, () => setPayload("right", { type: "for_time", reps: 10 })),
        },
        fieldHint: "sets",
      },
      { payload: { name: "Ok", sets: [setPayload("wrong", { type: "for_time", reps: 10 })] }, fieldHint: "hand" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 10 }, "nope")] }, fieldHint: "style" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 4 })] }, fieldHint: "goal.reps" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 5 })] }, fieldHint: "ok5" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 100 })] }, fieldHint: "ok100" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 105 })] }, fieldHint: "goal.reps" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "for_time", reps: 7 })] }, fieldHint: "goal.reps" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "max_reps", duration_seconds: 45 })] }, fieldHint: "duration" },
      { payload: { name: "Ok", sets: [setPayload("right", { type: "streak", target: 55 })] }, fieldHint: "goal.target" },
    ];

    for (const c of cases) {
      const res = await app.inject({ method: "POST", url: "/v1/routines", headers: auth, payload: c.payload });
      if (c.fieldHint === "ok5" || c.fieldHint === "ok100") {
        expect(res.statusCode).toBe(201);
      } else {
        expect(res.statusCode).toBe(400);
        expect((res.json() as { code: string }).code).toBe("validation_error");
      }
    }
  });

  it("defaults style to standard when omitted", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo Style");
    const created = await createRoutine(player.device_token, "Style Test", [
      setPayload("left", { type: "for_time", reps: 15 }),
    ]);
    const res = await app.inject({
      method: "GET",
      url: `/v1/routines/${created.id}`,
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    expect(res.statusCode).toBe(200);
    const routine = (res.json() as { routine: { sets: { style: string }[] } }).routine;
    expect(routine.sets[0]?.style).toBe("standard");
  });

  it("lists system routines without auth and merges own routines with token", async () => {
    if (skip) {
      return;
    }
    const anon = await app.inject({ method: "GET", url: "/v1/routines" });
    expect(anon.statusCode).toBe(200);
    const anonBody = anon.json() as { routines: { owner: string; id: string }[] };
    expect(anonBody.routines.some((r) => r.owner === "system" && r.id === ROUTINE_WALL_BALL_ID)).toBe(true);
    expect(anonBody.routines.every((r) => r.owner === "system")).toBe(true);

    const player = await claimTeen("Theo List");
    const mine = await createRoutine(player.device_token, "Mine", [
      setPayload("right", { type: "for_time", reps: 20 }),
    ]);
    const authed = await app.inject({
      method: "GET",
      url: "/v1/routines",
      headers: { authorization: `Bearer ${player.device_token}` },
    });
    const authedBody = authed.json() as { routines: { owner: string; id: string }[] };
    expect(authedBody.routines.filter((r) => r.owner === "me").some((r) => r.id === mine.id)).toBe(true);
    expectNoPrivateIdentityFields(authedBody);
  });

  it("another player cannot read, mutate, run, or read bests (404)", async () => {
    if (skip) {
      return;
    }
    const owner = await claimTeen("Theo Owner");
    const other = await claimTeen("Theo Other");
    const routine = await createRoutine(owner.device_token, "Secret", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    const otherAuth = { authorization: `Bearer ${other.device_token}` };
    const paths = [
      { method: "GET" as const, url: `/v1/routines/${routine.id}` },
      { method: "PUT" as const, url: `/v1/routines/${routine.id}`, payload: { name: "Hack", sets: [] } },
      { method: "DELETE" as const, url: `/v1/routines/${routine.id}` },
      { method: "GET" as const, url: `/v1/routines/${routine.id}/bests` },
      {
        method: "POST" as const,
        url: `/v1/routines/${routine.id}/runs`,
        payload: { client_run_id: randomUUID(), started_at: new Date().toISOString(), results: [] },
      },
    ];
    for (const p of paths) {
      const res = await app.inject({ ...p, headers: otherAuth });
      expect(res.statusCode).toBe(404);
    }
  });

  it("records runs for all goal types, idempotency, validation, and personal bests", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo Runs");
    const auth = { authorization: `Bearer ${player.device_token}` };

    const forTime = await createRoutine(player.device_token, "For Time", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    const maxReps = await createRoutine(player.device_token, "Max Reps", [
      setPayload("left", { type: "max_reps", duration_seconds: 30 }),
    ]);
    const streak = await createRoutine(player.device_token, "Streak", [
      setPayload("alternating", { type: "streak", target: 10 }),
    ]);

    const started = new Date().toISOString();
    const run1 = await app.inject({
      method: "POST",
      url: `/v1/routines/${forTime.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [
          { routine_set_id: forTime.sets[0]!.id, elapsed_ms: 50_000, completed: true },
        ],
      },
    });
    expect(run1.statusCode).toBe(201);
    expect((run1.json() as { new_bests: unknown[] }).new_bests.length).toBeGreaterThan(0);

    const clientRunId = randomUUID();
    const run2 = await app.inject({
      method: "POST",
      url: `/v1/routines/${forTime.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: clientRunId,
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [
          { routine_set_id: forTime.sets[0]!.id, elapsed_ms: 40_000, completed: true },
        ],
      },
    });
    expect(run2.statusCode).toBe(201);

    const replay = await app.inject({
      method: "POST",
      url: `/v1/routines/${forTime.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: clientRunId,
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [
          { routine_set_id: forTime.sets[0]!.id, elapsed_ms: 40_000, completed: true },
        ],
      },
    });
    expect(replay.statusCode).toBe(200);
    const run2Body = run2.json() as { run_id: string; new_bests: unknown[]; idempotent: boolean };
    const replayBody = replay.json() as { run_id: string; new_bests: unknown[]; idempotent: boolean };
    expect(run2Body.idempotent).toBe(false);
    expect(replayBody.idempotent).toBe(true);
    expect(replayBody.run_id).toBe(run2Body.run_id);
    expect(replayBody.new_bests).toEqual(run2Body.new_bests);
    expect(
      (run2Body.new_bests as { scope: string }[]).some((entry) => entry.scope === "routine"),
    ).toBe(true);

    const badMetric = await app.inject({
      method: "POST",
      url: `/v1/routines/${forTime.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [
          { routine_set_id: forTime.sets[0]!.id, reps: 10, completed: true },
        ],
      },
    });
    expect(badMetric.statusCode).toBe(400);

    await app.inject({
      method: "POST",
      url: `/v1/routines/${maxReps.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: maxReps.sets[0]!.id, reps: 22, completed: true }],
      },
    });
    await app.inject({
      method: "POST",
      url: `/v1/routines/${streak.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: streak.sets[0]!.id, longest_streak: 12, completed: true }],
      },
    });

    const bests = await app.inject({
      method: "GET",
      url: `/v1/routines/${forTime.id}/bests`,
      headers: auth,
    });
    expect(bests.statusCode).toBe(200);
    const bestsBody = bests.json() as {
      routine_best: { total_elapsed_ms: number } | null;
      set_bests: { best: { elapsed_ms: number } | null }[];
    };
    expect(bestsBody.routine_best?.total_elapsed_ms).toBe(40_000);
    expect(bestsBody.set_bests[0]?.best?.elapsed_ms).toBe(40_000);
  });

  it("DELETE returns 204 after a run and removes runs, results, and sets", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const player = await claimTeen("Theo Delete");
    const auth = { authorization: `Bearer ${player.device_token}` };
    const routine = await createRoutine(player.device_token, "Delete Me", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    const started = new Date().toISOString();
    await app.inject({
      method: "POST",
      url: `/v1/routines/${routine.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: routine.sets[0]!.id, elapsed_ms: 9000, completed: true }],
      },
    });
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/routines/${routine.id}`,
      headers: auth,
    });
    expect(del.statusCode).toBe(204);
    const runs = await pool.query(
      `SELECT 1 FROM routine_runs WHERE routine_id = $1::uuid LIMIT 1`,
      [routine.id],
    );
    const sets = await pool.query(
      `SELECT 1 FROM routine_sets WHERE routine_id = $1::uuid LIMIT 1`,
      [routine.id],
    );
    const results = await pool.query(
      `SELECT 1 FROM routine_set_results rsr
       JOIN routine_runs rr ON rr.id = rsr.run_id
       WHERE rr.routine_id = $1::uuid LIMIT 1`,
      [routine.id],
    );
    expect(runs.rowCount).toBe(0);
    expect(sets.rowCount).toBe(0);
    expect(results.rowCount).toBe(0);
  });

  it("returns 409 conflict when client_run_id is reused on another routine", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo Cross Run");
    const auth = { authorization: `Bearer ${player.device_token}` };
    const a = await createRoutine(player.device_token, "Routine A", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    const b = await createRoutine(player.device_token, "Routine B", [
      setPayload("left", { type: "for_time", reps: 15 }),
    ]);
    const clientRunId = randomUUID();
    const started = new Date().toISOString();
    await app.inject({
      method: "POST",
      url: `/v1/routines/${a.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: clientRunId,
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: a.sets[0]!.id, elapsed_ms: 5000, completed: true }],
      },
    });
    const cross = await app.inject({
      method: "POST",
      url: `/v1/routines/${b.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: clientRunId,
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: b.sets[0]!.id, elapsed_ms: 4000, completed: true }],
      },
    });
    expect(cross.statusCode).toBe(409);
    expect(cross.json()).toEqual({ code: "conflict", message: "client_run_id_reused" });
  });

  it("counts set bests from completed results even when the run has no completed_at", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo Partial");
    const auth = { authorization: `Bearer ${player.device_token}` };
    const routine = await createRoutine(player.device_token, "Partial Run", [
      setPayload("right", { type: "for_time", reps: 20 }),
    ]);
    const started = new Date().toISOString();
    await app.inject({
      method: "POST",
      url: `/v1/routines/${routine.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        results: [{ routine_set_id: routine.sets[0]!.id, elapsed_ms: 18_000, completed: true }],
      },
    });
    const bests = await app.inject({
      method: "GET",
      url: `/v1/routines/${routine.id}/bests`,
      headers: auth,
    });
    expect(bests.statusCode).toBe(200);
    const body = bests.json() as {
      routine_best: unknown;
      set_bests: { best: { elapsed_ms: number } | null }[];
    };
    expect(body.routine_best).toBeNull();
    expect(body.set_bests[0]?.best?.elapsed_ms).toBe(18_000);
  });

  it("keeps personal bests after routine edit retires old sets", async () => {
    if (skip) {
      return;
    }
    const player = await claimTeen("Theo Edit");
    const auth = { authorization: `Bearer ${player.device_token}` };
    const routine = await createRoutine(player.device_token, "Edit Me", [
      setPayload("right", { type: "for_time", reps: 15 }),
    ]);
    const oldSetId = routine.sets[0]!.id;
    const started = new Date().toISOString();
    await app.inject({
      method: "POST",
      url: `/v1/routines/${routine.id}/runs`,
      headers: auth,
      payload: {
        client_run_id: randomUUID(),
        started_at: started,
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: oldSetId, elapsed_ms: 12_000, completed: true }],
      },
    });

    const updated = await app.inject({
      method: "PUT",
      url: `/v1/routines/${routine.id}`,
      headers: auth,
      payload: {
        name: "Edit Me v2",
        sets: [setPayload("left", { type: "max_reps", duration_seconds: 60 })],
      },
    });
    expect(updated.statusCode).toBe(200);
    const newSetId = (updated.json() as { routine: { sets: { id: string }[] } }).routine.sets[0]!.id;
    expect(newSetId).not.toBe(oldSetId);

    const bests = await app.inject({
      method: "GET",
      url: `/v1/routines/${routine.id}/bests`,
      headers: auth,
    });
    const body = bests.json() as { set_bests: { routine_set_id: string; best: unknown }[] };
    const oldBest = body.set_bests.find((b) => b.routine_set_id === oldSetId);
    expect(oldBest?.best).toBeTruthy();
  });

  it("bootstrap catalog unchanged for seeded system routines", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    expect(res.statusCode).toBe(200);
    const catalog = (res.json() as { catalog: { routines: { id: string }[]; games: unknown[] } }).catalog;
    expect(catalog.routines.some((r) => r.id === ROUTINE_WALL_BALL_ID)).toBe(true);
    const player = await claimTeen("Theo Bootstrap");
    await createRoutine(player.device_token, "Hidden", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    const again = await app.inject({ method: "GET", url: "/v1/bootstrap" });
    const routinesAfter = (again.json() as { catalog: { routines: { id: string }[] } }).catalog.routines;
    expect(routinesAfter.some((r) => r.id === ROUTINE_WALL_BALL_ID)).toBe(true);
    expect(routinesAfter.length).toBe(catalog.routines.length);
    expectNoPrivateIdentityFields(again.json());
  });

  it("GET system routine by id without leaking private routines", async () => {
    if (skip) {
      return;
    }
    const res = await app.inject({ method: "GET", url: `/v1/routines/${ROUTINE_WALL_BALL_ID}` });
    expect(res.statusCode).toBe(200);
    const routine = (res.json() as { routine: { owner: string; phases: unknown[] } }).routine;
    expect(routine.owner).toBe("system");
    expect(routine.phases.length).toBeGreaterThan(0);
  });

  it("does not cache routine runs on header idempotency table", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const before = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM idempotency_keys WHERE route LIKE '%/runs'`,
    );
    const player = await claimTeen("Theo Idem");
    const routine = await createRoutine(player.device_token, "Idem", [
      setPayload("right", { type: "for_time", reps: 10 }),
    ]);
    await app.inject({
      method: "POST",
      url: `/v1/routines/${routine.id}/runs`,
      headers: {
        authorization: `Bearer ${player.device_token}`,
        "idempotency-key": randomUUID(),
      },
      payload: {
        client_run_id: randomUUID(),
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        results: [{ routine_set_id: routine.sets[0]!.id, elapsed_ms: 1000, completed: true }],
      },
    });
    const after = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM idempotency_keys WHERE route LIKE '%/runs'`,
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });
});
