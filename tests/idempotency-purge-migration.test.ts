import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const PURGE_SQL = `
  DELETE FROM idempotency_keys
  WHERE response_body->>'device_token' IS NOT NULL
     OR response_body->>'claim_secret' IS NOT NULL
     OR response_body #>> '{invite,code}' IS NOT NULL
     OR (response_body::text ~ 'wst_[A-Za-z0-9_-]{10,}');
`;

describe("idempotency secret-cache purge SQL", () => {
  let skip = true;

  beforeAll(async () => {
    skip = !(await requireIntegrationDatabase());
  });

  afterAll(async () => {
    if (skip) {
      return;
    }
    await getPool().query(`DELETE FROM idempotency_keys WHERE principal_id LIKE 'purge-test-%'`);
  });

  it("deletes only rows whose cached response contains a secret", async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    const secretKey = `purge-test-secret-${randomUUID()}`;
    const safeKey = `purge-test-safe-${randomUUID()}`;
    const route = "POST /v1/example";

    await pool.query(
      `INSERT INTO idempotency_keys (
         principal_id, route, idempotency_key, body_hash,
         response_status, response_body, expires_at, owner_token, reserved_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, now() + interval '1 day', $7, now())`,
      [
        secretKey,
        route,
        "idem-secret",
        "hash1",
        201,
        JSON.stringify({ device_token: "wst_deadbeef" }),
        `purge-owner-${secretKey}`,
      ],
    );
    await pool.query(
      `INSERT INTO idempotency_keys (
         principal_id, route, idempotency_key, body_hash,
         response_status, response_body, expires_at, owner_token, reserved_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, now() + interval '1 day', $7, now())`,
      [safeKey, route, "idem-safe", "hash2", 200, JSON.stringify({ status: "posted" }), `purge-owner-${safeKey}`],
    );

    await pool.query(PURGE_SQL);

    const remaining = await pool.query<{ principal_id: string }>(
      `SELECT principal_id FROM idempotency_keys WHERE principal_id = ANY($1::text[])`,
      [[secretKey, safeKey]],
    );
    expect(remaining.rowCount).toBe(1);
    expect(remaining.rows[0]?.principal_id).toBe(safeKey);
  });
});