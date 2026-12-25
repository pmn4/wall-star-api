import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { getPool } from "../db.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Routes that dedupe on domain keys; header idempotency must not shadow them. */
function skipsHeaderIdempotency(request: FastifyRequest): boolean {
  const path = request.routeOptions.url ?? request.url.split("?")[0];
  return request.method === "POST" && path === "/v1/sets";
}

export async function registerIdempotency(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!MUTATING.has(request.method) || skipsHeaderIdempotency(request)) {
      return;
    }
    const key = request.headers["idempotency-key"];
    if (typeof key !== "string" || key.length < 8) {
      return;
    }
    const route = `${request.method} ${request.routeOptions.url ?? request.url}`;
    const pool = getPool();
    const existing = await pool.query<{
      response_status: number;
      response_body: unknown;
    }>("SELECT response_status, response_body FROM idempotency_keys WHERE key = $1 AND route = $2", [
      key,
      route,
    ]);
    if (existing.rowCount && existing.rows[0]) {
      const row = existing.rows[0];
      reply.header("Idempotency-Replayed", "true");
      return reply.status(row.response_status).send(row.response_body);
    }
    (request as FastifyRequest & { idempotencyKey?: string }).idempotencyKey = key;
    (request as FastifyRequest & { idempotencyRoute?: string }).idempotencyRoute = route;
  });

  app.addHook("onSend", async (request, reply, payload) => {
    if (skipsHeaderIdempotency(request)) {
      return payload;
    }
    const key = (request as FastifyRequest & { idempotencyKey?: string }).idempotencyKey;
    const route = (request as FastifyRequest & { idempotencyRoute?: string }).idempotencyRoute;
    if (!key || !route || reply.statusCode >= 500) {
      return payload;
    }
    let body: unknown = payload;
    if (typeof payload === "string") {
      try {
        body = JSON.parse(payload) as unknown;
      } catch {
        return payload;
      }
    }
    await getPool().query(
      `INSERT INTO idempotency_keys (key, route, response_status, response_body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING`,
      [key, route, reply.statusCode, JSON.stringify(body)],
    );
    return payload;
  });
}