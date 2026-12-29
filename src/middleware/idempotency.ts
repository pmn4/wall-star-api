import { createHash, randomUUID } from "node:crypto";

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
/** Waiters poll up to this long for an in-flight reservation before returning 409. */
export const IN_PROGRESS_MAX_WAIT_MS = 15_000;
const POLL_INTERVAL_INITIAL_MS = 25;
const POLL_INTERVAL_MAX_MS = 500;
/** Stale reservations can be taken over by a new request after this age. */
export const STALE_RESERVATION_MS = 60_000;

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
  await getPool().query(
    `DELETE FROM idempotency_keys WHERE expires_at IS NOT NULL AND expires_at <= now()`,
  );
}

type CacheRow = {
  response_status: number;
  response_body: unknown;
  body_hash: string;
  expires_at: string | null;
  owner_token: string;
  reserved_at: string;
};

type IdempotencyRequestState = {
  idempotencyKey: string;
  route: string;
  principalId: string;
  bodyHash: string;
  ownerToken: string;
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
    `SELECT response_status, response_body, body_hash, expires_at, owner_token, reserved_at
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

async function deleteExpiredCacheRow(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<void> {
  await pool.query(
    `DELETE FROM idempotency_keys
     WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
       AND expires_at IS NOT NULL AND expires_at <= now()`,
    [principalId, route, idempotencyKey],
  );
}

async function releaseReservation(pool: Pool, state: IdempotencyRequestState): Promise<void> {
  await pool.query(
    `DELETE FROM idempotency_keys
     WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
       AND owner_token = $4
       AND response_status = $5`,
    [state.principalId, state.route, state.idempotencyKey, state.ownerToken, RESERVATION_STATUS],
  );
}

async function tryInsertReservation(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
  bodyHash: string,
  ownerToken: string,
): Promise<boolean> {
  const expiresAt = new Date(Date.now() + CACHE_TTL_MS).toISOString();
  const inserted = await pool.query(
    `INSERT INTO idempotency_keys (
       principal_id, route, idempotency_key, body_hash,
       response_status, response_body, expires_at, owner_token, reserved_at
     )
     VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6, $7, now())
     ON CONFLICT (principal_id, route, idempotency_key) DO NOTHING
     RETURNING principal_id`,
    [principalId, route, idempotencyKey, bodyHash, RESERVATION_STATUS, expiresAt, ownerToken],
  );
  return (inserted.rowCount ?? 0) > 0;
}

async function tryTakeStaleReservation(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
  bodyHash: string,
  ownerToken: string,
): Promise<boolean> {
  const expiresAt = new Date(Date.now() + CACHE_TTL_MS).toISOString();
  const updated = await pool.query(
    `UPDATE idempotency_keys
     SET owner_token = $4,
         reserved_at = now(),
         body_hash = $5,
         expires_at = $6,
         response_body = '{}'::jsonb
     WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
       AND response_status = $7
       AND reserved_at < now() - ($8::bigint * interval '1 millisecond')
     RETURNING principal_id`,
    [
      principalId,
      route,
      idempotencyKey,
      ownerToken,
      bodyHash,
      expiresAt,
      RESERVATION_STATUS,
      STALE_RESERVATION_MS,
    ],
  );
  return (updated.rowCount ?? 0) > 0;
}

async function acquireReservation(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
  bodyHash: string,
): Promise<{ acquired: boolean; ownerToken: string }> {
  const ownerToken = randomUUID();
  if (await tryInsertReservation(pool, principalId, route, idempotencyKey, bodyHash, ownerToken)) {
    return { acquired: true, ownerToken };
  }
  if (await tryTakeStaleReservation(pool, principalId, route, idempotencyKey, bodyHash, ownerToken)) {
    return { acquired: true, ownerToken };
  }
  return { acquired: false, ownerToken };
}

export type IdempotencyTestHookContext = {
  pool: Pool;
  principalId: string;
  route: string;
  idempotencyKey: string;
};

type WaitForCompletedRowFn = (
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
) => Promise<CacheRow | undefined>;

export type IdempotencyTestHooks = {
  /** Vitest integration only; production leaves hooks unset. */
  waitForCompletedRow?: WaitForCompletedRowFn;
  afterAcquireFailsBeforeReload?: (ctx: IdempotencyTestHookContext) => Promise<void>;
};

let idempotencyTestHooks: IdempotencyTestHooks | undefined;

/** Test seam: no-op in production when hooks are unset. */
export function setIdempotencyTestHooks(hooks: IdempotencyTestHooks | undefined): void {
  idempotencyTestHooks = hooks;
}

async function waitForCompletedRowImpl(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<CacheRow | undefined> {
  const deadline = Date.now() + IN_PROGRESS_MAX_WAIT_MS;
  let pollMs = POLL_INTERVAL_INITIAL_MS;
  while (Date.now() < deadline) {
    const row = await loadCacheRow(pool, principalId, route, idempotencyKey);
    if (!row) {
      return undefined;
    }
    if (rowIsExpired(row)) {
      await deleteExpiredCacheRow(pool, principalId, route, idempotencyKey);
      return undefined;
    }
    if (row.response_status !== RESERVATION_STATUS) {
      return row;
    }
    await sleep(pollMs);
    pollMs = Math.min(pollMs * 2, POLL_INTERVAL_MAX_MS);
  }
  return undefined;
}

async function waitForCompletedRow(
  pool: Pool,
  principalId: string,
  route: string,
  idempotencyKey: string,
): Promise<CacheRow | undefined> {
  const override = idempotencyTestHooks?.waitForCompletedRow;
  if (override) {
    return override(pool, principalId, route, idempotencyKey);
  }
  return waitForCompletedRowImpl(pool, principalId, route, idempotencyKey);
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
    await pool.query(
      `DELETE FROM idempotency_keys
       WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3`,
      [principalId, route, idempotencyKey],
    );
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

    let pollMs = POLL_INTERVAL_INITIAL_MS;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      let row = await loadCacheRow(pool, principalId, route, idempotencyKey);
      if (row && rowIsExpired(row)) {
        await deleteExpiredCacheRow(pool, principalId, route, idempotencyKey);
        row = undefined;
      }

      if (!row) {
        const reservation = await acquireReservation(pool, principalId, route, idempotencyKey, bodyHash);
        if (reservation.acquired) {
          setRequestState(request, {
            idempotencyKey,
            route,
            principalId,
            bodyHash,
            ownerToken: reservation.ownerToken,
          });
          return;
        }
        await sleep(pollMs);
        pollMs = Math.min(pollMs * 2, POLL_INTERVAL_MAX_MS);
        continue;
      }

      if (row.response_status === RESERVATION_STATUS) {
        const completed = await waitForCompletedRow(pool, principalId, route, idempotencyKey);
        if (!completed) {
          const reservation = await acquireReservation(pool, principalId, route, idempotencyKey, bodyHash);
          if (reservation.acquired) {
            setRequestState(request, {
              idempotencyKey,
              route,
              principalId,
              bodyHash,
              ownerToken: reservation.ownerToken,
            });
            return;
          }
          const hook = idempotencyTestHooks?.afterAcquireFailsBeforeReload;
          if (hook) {
            await hook({ pool, principalId, route, idempotencyKey });
          }
          const afterWait = await loadCacheRow(pool, principalId, route, idempotencyKey);
          if (afterWait && afterWait.response_status !== RESERVATION_STATUS && !rowIsExpired(afterWait)) {
            const outcome = await replayOrReject(
              pool,
              afterWait,
              bodyHash,
              reply,
              principalId,
              route,
              idempotencyKey,
            );
            if (outcome === "replayed" || outcome === "conflict") {
              return;
            }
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
      pollMs = POLL_INTERVAL_INITIAL_MS;
    }

    sendInProgress(reply);
  });

  app.addHook("onError", async (request) => {
    const state = requestState(request);
    if (!state) {
      return;
    }
    await releaseReservation(getPool(), state);
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const state = requestState(request);
    if (!state) {
      return payload;
    }

    if (reply.statusCode >= 500) {
      await releaseReservation(getPool(), state);
      return payload;
    }

    if (reply.statusCode >= 400) {
      await releaseReservation(getPool(), state);
      return payload;
    }

    const body = parsePayload(payload);
    if (body === undefined) {
      return payload;
    }
    if (responsePayloadContainsSecrets(body)) {
      request.log.error({ route: state.route }, "refused to cache idempotency response containing secrets");
      await releaseReservation(getPool(), state);
      return payload;
    }

    const expiresAt = new Date(Date.now() + CACHE_TTL_MS);
    await getPool().query(
      `UPDATE idempotency_keys
       SET response_status = $5,
           response_body = $6,
           expires_at = $7,
           body_hash = $8
       WHERE principal_id = $1 AND route = $2 AND idempotency_key = $3
         AND owner_token = $4
         AND response_status = $9`,
      [
        state.principalId,
        state.route,
        state.idempotencyKey,
        state.ownerToken,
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