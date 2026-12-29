import { randomUUID } from "node:crypto";

import pg from "pg";

import { describe, expect, it } from "vitest";

import { IDEMPOTENCY_SECRET_CACHE_PURGE_SQL, responsePayloadContainsSecrets } from "../src/middleware/idempotencySecrets.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

/**
 * node-pg-migrate runs merged migrations in order; we stop before 1735067100000 so rows can be
 * inserted in the legacy key-PK schema, then apply the widened purge SQL shared with runtime scans.
 */
describe("idempotency legacy schema secret purge", () => {
  it(
    "removes nested and top-level secret payloads from pre-scoping rows",
    async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up 1735066800000 --timestamp");

      const pool = new pg.Pool({ connectionString: url });
      const safeKey = `legacy-safe-${randomUUID()}`;
      const secretRows = [
        { key: `legacy-nested-claim-${randomUUID()}`, body: { envelope: { claim_secret: "fixture-secret" } } },
        { key: `legacy-nested-device-${randomUUID()}`, body: { meta: { device_token: "raw_install_token_value" } } },
        { key: `legacy-invite-code-${randomUUID()}`, body: { invite_code: "WOLVES99" } },
        { key: `legacy-code-${randomUUID()}`, body: { code: "JOIN42" } },
      ];

      for (const row of secretRows) {
        await pool.query(
          `INSERT INTO idempotency_keys (key, route, response_status, response_body)
           VALUES ($1, $2, 201, $3::jsonb)`,
          [row.key, "POST /v1/example", JSON.stringify(row.body)],
        );
        expect(responsePayloadContainsSecrets(row.body)).toBe(true);
      }

      await pool.query(
        `INSERT INTO idempotency_keys (key, route, response_status, response_body)
         VALUES ($1, $2, 200, $3::jsonb)`,
        [safeKey, "POST /v1/example", JSON.stringify({ status: "posted" })],
      );

      await pool.query(IDEMPOTENCY_SECRET_CACHE_PURGE_SQL);

      const remaining = await pool.query<{ key: string }>(
        `SELECT key FROM idempotency_keys WHERE key = ANY($1::text[])`,
        [[...secretRows.map((r) => r.key), safeKey]],
      );
      expect(remaining.rowCount).toBe(1);
      expect(remaining.rows[0]?.key).toBe(safeKey);
      await pool.end();
    });
    },
    120_000,
  );
});