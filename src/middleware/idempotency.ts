import { createHash } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";

import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { getPool } from "../db.js";
import { canonicalJsonString } from "./canonicalJson.js";
import "./idempotencyConfig.js";
import { responsePayloadContainsSecrets } from "./idempotencySecrets.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_KEY_LENGTH = 8;
/** Reserved response_status while the handler is in flight (insert-first lock). */
const RESERVATION_STATUS = 0;
const IN_PROGRESS_POLL_MS = 25;
const IN_PROGRESS_MAX_WAIT_MS = 15_000;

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
  return createHash("sha256").update(canonicalJsonString(body)).digest("hex");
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function purgeExpiredCacheRows(): Promise<void> {
  await getPool().query(`DELETE FROM idempotency_keys WHERE expires_at IS NOT NULL AND expires_at < now()`);
}

type CacheRow = {
  response_status: number;
  response_body: unknown;
  body_hash: string;
  expires_at: string | null;
};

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

async function loadCacheRow(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<CacheRow | undefined> {
  const existing = await pool.query<CacheRow>(
    `SELECT response_status, response_body, body_hash, expires_at
     FROM idempotency_keys
     WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
     LIMIT 1`,
    [principalId, route, idempotencyKey],
  );
  return existing.rows[0];
}

function rowIsExpired(row: CacheRow): boolean {
  if (row.expires_at == null) {
    return false;
  }
  return new Date(row.expires_at).getTime() <= Date.now();
}

async function deleteCacheRow(pool: Pool, principalId: string, route: string, idempotencyKey: string): Promise<void> {
  await pool.query(
    `DELETE FROM idempotency_keys
     WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3`,
    [principalId, route, idempotencyKey],
  );
}

async function tryReserveCacheRow(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
  bodyHash: string,
): Promise<boolean> {
  const expiresAt = new Date(Date.now() + CACHE_TTL_MS).toISOString();
  const inserted = await pool.query(
    `INSERT INTO idempotency_keys (
       principal_id, route, idempotency_key, body_hash,
       response_status, response_body, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)
     ON CONFLICT (principal_id, route, idempotency_key) DO NOTHING
     RETURNING principal_id`,
    [principalId, route, idempotencyKey, bodyHash, RESERVATION_STATUS, expiresAt],
  );
  return (inserted.rowCount ?? 0) > 0;
}

async function waitForCompletedRow(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<CacheRow | undefined> {
  const deadline = Date.now() + IN_PROGRESS_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    const row = await loadCacheRow(pool, principalId, route, idempotencyKey);
    if (!row) {
      return undefined;
    }
    if (rowIsExpired(row)) {
      await deleteCacheRow(pool, principalId, route, idempotencyKey);
      return undefined;
    }
    if (row.response_status !== RESERVATION_STATUS) {
      return row;
    }
    await sleep(IN_PROGRESS_POLL_MS);
  }
  return undefined;
}

function sendInProgress(reply: FastifyReply): void {
  void reply
    .status(409)
    .send(
      errorBody(
        ApiErrorCode.idempotencyInProgress,
        "Another request with this Idempotency-Key is still in progress; retry after a short delay",
      ),
    );
}

async function replayOrReject(
  pool: Pool,
  row: CacheRow,
  bodyHash: string,
  reply: FastifyReply,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<"replayed" | "conflict" | "secret_purged"> {
  if (row.body_hash !== bodyHash) {
    void reply
      .status(422)
      .send(
        errorBody(
          ApiErrorCode.idempotencyConflict,
          "Idempotency-Key was already used with a different request body",
        ),
      );
    return "conflict";
  }
  if (responsePayloadContainsSecrets(row.response_body)) {
    await deleteCacheRow(pool, principalId, route, idempotencyKey);
    return "secret_purged";
  }
  reply.header("Idempotency-Replayed", "true");
  void reply.status(row.response_status).send(row.response_body);
  return "replayed";
}

export async function registerIdempotency(app: FastifyInstance): Promise<void> {
  app.addHook("onRoute", (routeOptions) => {
    const cfg = routeOptions.config?.headerIdempotency;
    if (!cfg) {
      return;
    }
    if (cfg.responseIsSecretFree !== true) {
      const method = routeOptions.method;
      const methods = Array.isArray(method) ? method : [method];
      const url = routeOptions.url ?? "";
      throw new Error(
        `headerIdempotency on ${methods.join(",")} ${url} requires responseIsSecretFree: true`,
      );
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
    if (!config) {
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

    for (let attempt = 0; attempt < 40; attempt += 1) {
      let row = await loadCacheRow(pool, principalId, route, idempotencyKey);
      if (row && rowIsExpired(row)) {
        await deleteCacheRow(pool, principalId, route, idempotencyKey);
        row = undefined;
      }

      if (!row) {
        const reserved = await tryReserveCacheRow(pool, principalId, route, idempotencyKey, bodyHash);
        if (reserved) {
          setRequestState(request, { idempotencyKey, route, principalId, bodyHash });
          return;
        }
        await sleep(IN_PROGRESS_POLL_MS);
        continue;
      }

      if (row.response_status === RESERVATION_STATUS) {
        const completed = await waitForCompletedRow(pool, principalId, route, idempotencyKey);
        if (!completed) {
          const reserved = await tryReserveCacheRow(pool, principalId, route, idempotencyKey, bodyHash);
          if (reserved) {
            setRequestState(request, { idempotencyKey, route, principalId, bodyHash });
            return;
          }
          sendInProgress(reply);
          return;
        }
        row = completed;
      }

      const outcome = await replayOrReject(pool, row, bodyHash, reply, principalId, route, idempotencyKey);
      if (outcome === "replayed" || outcome === "conflict") {
        return;
      }
      // secret_purged: loop to reserve fresh
    }

    sendInProgress(reply);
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
      await getPool().query(
        `DELETE FROM idempotency_keys
         WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3`,
        [state.principalId, state.route, state.idempotencyKey],
      );
      return payload;
    }

    const expiresAt = new Date(Date.now() + CACHE_TTL_MS);
    await getPool().query(
      `UPDATE idempotency_keys
       SET response_status = $4,
           response_body = $5,
           expires_at = $6,
           body_hash = $7
       WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
         AND response_status = $8`,
      [
        state.principalId,
        state.route,
        state.idempotencyKey,
        reply.statusCode,
        body,
        expiresAt.toISOString(),
        state.bodyHash,
        RESERVATION_STATUS,
      ],
    );
    return payload;
  });
}