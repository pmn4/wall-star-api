import { createHash } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { getPool } from "../db.js";
import { canonicalJson } from "./canonicalJson.js";
import "./idempotencyConfig.js";
import { responsePayloadContainsSecrets } from "./idempotencySecrets.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_KEY_LENGTH = 8;

const allowlistedRouteKeys = new Set<string>();

function routeKey(method: string, url: string): string {
  return `${method} ${url}`;
}

function readIdempotencyHeader(request: FastifyRequest): string | null {
  const raw = request.headers["idempotency-key"];
  if (typeof raw !== "string" || raw.length < MIN_KEY_LENGTH) {
    return null;
  }
  return raw;
}

function hashRequestBody(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

function parsePayload(payload: unknown): unknown {
  if (typeof payload !== "string") {
    return payload;
  }
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return payload;
  }
}

async function purgeExpiredCacheRows(): Promise<void> {
  await getPool().query(`DELETE FROM idempotency_keys WHERE expires_at IS NOT NULL AND expires_at < now()`);
}

type IdempotencyRequestState = {
  idempotencyKey: string;
  route: string;
  principalId: string;
  bodyHash: string;
};

function requestState(request: FastifyRequest): IdempotencyRequestState | undefined {
  return (request as FastifyRequest & { headerIdempotency?: IdempotencyRequestState }).headerIdempotency;
}

function setRequestState(request: FastifyRequest, state: IdempotencyRequestState): void {
  (request as FastifyRequest & { headerIdempotency?: IdempotencyRequestState }).headerIdempotency = state;
}

export async function registerIdempotency(app: FastifyInstance): Promise<void> {
  app.addHook("onRoute", (routeOptions) => {
    const headerConfig = routeOptions.config?.headerIdempotency;
    if (!headerConfig) {
      return;
    }
    if (headerConfig.responseIsSecretFree !== true) {
      const url = routeOptions.url ?? "(unknown)";
      throw new Error(`Route ${url} must set headerIdempotency.responseIsSecretFree: true`);
    }
    const method = routeOptions.method;
    const methods = Array.isArray(method) ? method : [method];
    const url = routeOptions.url ?? "";
    for (const m of methods) {
      if (typeof m === "string") {
        allowlistedRouteKeys.add(routeKey(m.toUpperCase(), url));
      }
    }
  });

  app.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!MUTATING.has(request.method)) {
      return;
    }
    const idempotencyKey = readIdempotencyHeader(request);
    if (!idempotencyKey) {
      return;
    }

    const pattern = request.routeOptions.url ?? request.url.split("?")[0];
    const route = routeKey(request.method, pattern);
    if (!allowlistedRouteKeys.has(route)) {
      return;
    }

    const config = request.routeOptions.config?.headerIdempotency;
    if (!config?.responseIsSecretFree) {
      return;
    }

    let principalId: string;
    try {
      principalId = await config.resolvePrincipalId(request);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const bodyHash = hashRequestBody(request.body);
    const pool = getPool();

    void purgeExpiredCacheRows();

    const existing = await pool.query<{
      response_status: number;
      response_body: unknown;
      body_hash: string;
    }>(
      `SELECT response_status, response_body, body_hash
       FROM idempotency_keys
       WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
         AND (expires_at IS NULL OR expires_at > now())
       LIMIT 1`,
      [principalId, route, idempotencyKey],
    );

    const row = existing.rows[0];
    if (row) {
      if (row.body_hash !== bodyHash) {
        void reply
          .status(422)
          .send(
            errorBody(
              ApiErrorCode.idempotencyConflict,
              "Idempotency-Key was already used with a different request body",
            ),
          );
        return;
      }
      if (responsePayloadContainsSecrets(row.response_body)) {
        await pool.query(
          `DELETE FROM idempotency_keys
           WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3`,
          [principalId, route, idempotencyKey],
        );
      } else {
        reply.header("Idempotency-Replayed", "true");
        return reply.status(row.response_status).send(row.response_body);
      }
    }

    setRequestState(request, {
      idempotencyKey,
      route,
      principalId,
      bodyHash,
    });
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const state = requestState(request);
    if (!state || reply.statusCode >= 500) {
      return payload;
    }

    const body = parsePayload(payload);
    if (body === undefined) {
      return payload;
    }
    if (responsePayloadContainsSecrets(body)) {
      request.log.error({ route: state.route }, "refused to cache idempotency response containing secrets");
      return payload;
    }

    const pool = getPool();
    await pool.query(
      `DELETE FROM idempotency_keys
       WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
         AND expires_at IS NOT NULL AND expires_at <= now()`,
      [state.principalId, state.route, state.idempotencyKey],
    );

    const expiresAt = new Date(Date.now() + CACHE_TTL_MS);
    await pool.query(
      `INSERT INTO idempotency_keys (
         principal_id, route, idempotency_key, body_hash,
         response_status, response_body, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (principal_id, route, idempotency_key) DO NOTHING`,
      [
        state.principalId,
        state.route,
        state.idempotencyKey,
        state.bodyHash,
        reply.statusCode,
        body,
        expiresAt.toISOString(),
      ],
    );
    return payload;
  });
}