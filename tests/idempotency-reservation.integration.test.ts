import { randomUUID } from "node:crypto";

import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { getPool } from "../src/db.js";
import {
  registerIdempotency,
  setIdempotencyTestHooks,
  STALE_RESERVATION_MS,
} from "../src/middleware/idempotency.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const TEST_ROUTE = "POST /v1/test/idempotency/harness";
const TEST_PRINCIPAL = "idempotency-harness-principal-fixture";

type HarnessMode = "ok" | "throw" | "500" | "hold";

function idemKey(): string {
  return randomUUID().replace(/-/g, "");
}

describe(
  "idempotency reservation ownership (integration)",
  { timeout: 120_000 },
  () => {
  let skip = true;
  let app: FastifyInstance;
  let mode: HarnessMode = "ok";
  let releaseHold: (() => void) | null = null;

  beforeAll(async () => {
    skip = !(await requireIntegrationDatabase());
    if (skip) {
      return;
    }

    app = Fastify();
    await registerIdempotency(app);
    app.post(
      "/v1/test/idempotency/harness",
      {
        config: {
          headerIdempotency: {
            responseIsSecretFree: true,
            resolvePrincipalId: async () => TEST_PRINCIPAL,
          },
        },
      },
      async (_request, reply) => {
        if (mode === "throw") {
          throw new Error("simulated handler failure");
        }
        if (mode === "500") {
          return reply.status(500).send({ code: "internal_error", message: "simulated failure" });
        }
        if (mode === "hold") {
          await new Promise<void>((resolve) => {
            releaseHold = resolve;
          });
          return reply.status(201).send({ ok: "late-owner" });
        }
        return reply.status(201).send({ ok: true });
      },
    );
    await app.ready();
  });

  afterEach(() => {
    setIdempotencyTestHooks(undefined);
  });

  afterAll(async () => {
    setIdempotencyTestHooks(undefined);
    if (!skip) {
      await app.close();
    }
  });

  it("releases a thrown handler so the retry runs fresh without 409", async () => {
    if (skip) {
      return;
    }
    const key = idemKey();
    mode = "throw";
    const failed = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 1 },
    });
    expect(failed.statusCode).toBe(500);
    mode = "ok";
    const retry = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 1 },
    });
    expect(retry.statusCode).toBe(201);
    expect((retry.json() as { ok: boolean }).ok).toBe(true);
    expect(retry.headers["idempotency-replayed"]).toBeUndefined();
  });

  it("releases a 500 response so the retry runs fresh", async () => {
    if (skip) {
      return;
    }
    const key = idemKey();
    mode = "500";
    const failed = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 2 },
    });
    expect(failed.statusCode).toBe(500);
    mode = "ok";
    const retry = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 2 },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.headers["idempotency-replayed"]).toBeUndefined();
  });

  it("takes over a status-0 row older than the stale threshold", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const key = idemKey();
    await pool.query(
      `INSERT INTO idempotency_keys (
         principal_id, route, idempotency_key, body_hash,
         response_status, response_body, expires_at, owner_token, reserved_at
       ) VALUES ($1, $2, $3, $4, 0, '{}'::jsonb, now() + interval '1 day', $5, now() - interval '2 minutes')`,
      [TEST_PRINCIPAL, TEST_ROUTE, key, "stale-hash", "stale-owner-token"],
    );

    mode = "ok";
    const taken = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 3 },
    });
    expect(taken.statusCode).toBe(201);
    expect(STALE_RESERVATION_MS).toBe(60_000);

    const row = await pool.query<{ owner_token: string; response_status: number }>(
      `SELECT owner_token, response_status FROM idempotency_keys
       WHERE principal_id = $1 AND idempotency_key = $2`,
      [TEST_PRINCIPAL, key],
    );
    expect(row.rows[0]?.response_status).toBe(201);
    expect(row.rows[0]?.owner_token).not.toBe("stale-owner-token");
  });

  it("ignores a late completion from a superseded owner token", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const key = idemKey();
    mode = "hold";
    releaseHold = null;

    const late = app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 4 },
    });

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const pending = await pool.query(
        `SELECT 1 FROM idempotency_keys WHERE principal_id = $1 AND idempotency_key = $2`,
        [TEST_PRINCIPAL, key],
      );
      if (pending.rowCount) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    await pool.query(
      `UPDATE idempotency_keys
       SET reserved_at = now() - interval '2 minutes'
       WHERE principal_id = $1 AND idempotency_key = $2`,
      [TEST_PRINCIPAL, key],
    );

    mode = "ok";
    const takeover = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 4 },
    });
    expect(takeover.statusCode).toBe(201);
    expect((takeover.json() as { ok: boolean }).ok).toBe(true);

    releaseHold?.();
    const lateRes = await late;
    expect(lateRes.statusCode).toBe(201);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 4 },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotency-replayed"]).toBe("true");
    expect((replay.json() as { ok: boolean }).ok).toBe(true);
  });

  it("replays a completed row instead of 409 when acquire fails after wait", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const key = idemKey();
    mode = "hold";
    releaseHold = null;

    const inFlight = app.inject({
      method: "POST",
      url: "/v1/test/idempotency/harness",
      headers: { "idempotency-key": key },
      payload: { n: 5 },
    });

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const pending = await pool.query(
        `SELECT response_status FROM idempotency_keys WHERE principal_id = $1 AND idempotency_key = $2`,
        [TEST_PRINCIPAL, key],
      );
      if (pending.rows[0]?.response_status === 0) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const completedBody = { ok: "completed-after-wait-timeout" };
    setIdempotencyTestHooks({
      waitForCompletedRow: async () => undefined,
      afterAcquireFailsBeforeReload: async (ctx) => {
        await ctx.pool.query(
          `UPDATE idempotency_keys
           SET response_status = 201,
               response_body = $3::jsonb
           WHERE principal_id = $1 AND idempotency_key = $2`,
          [ctx.principalId, ctx.idempotencyKey, JSON.stringify(completedBody)],
        );
      },
    });

    mode = "ok";
    try {
      const waiter = await app.inject({
        method: "POST",
        url: "/v1/test/idempotency/harness",
        headers: { "idempotency-key": key },
        payload: { n: 5 },
      });

      expect(waiter.statusCode).toBe(201);
      expect(waiter.headers["idempotency-replayed"]).toBe("true");
      expect((waiter.json() as { ok: string }).ok).toBe(completedBody.ok);
    } finally {
      setIdempotencyTestHooks(undefined);
    }

    releaseHold?.();
    await inFlight;
  });
  },
);