import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("idempotency principal-scope migration roundtrip", () => {
  it(
    "runs migration 1735067110000 up, down, and up when pinned below later migrations",
    async () => {
      const ready = await requireIntegrationDatabase();
      if (!ready || !baseUrl) {
        return;
      }

      await withIsolatedDatabase(baseUrl, async (url) => {
        runMigrations(url, "up 1735067110000 --timestamp");
        const pool = new pg.Pool({ connectionString: url });
        try {
        await pool.query(
          `INSERT INTO idempotency_keys (
             principal_id, route, idempotency_key, body_hash,
             response_status, response_body, expires_at
           ) VALUES ($1, $2, $3, $4, 200, $5::jsonb, now() + interval '1 day')`,
          [
            "roundtrip-principal",
            "POST /v1/example",
            "roundtrip-key",
            "hash-fixture",
            JSON.stringify({ ok: true }),
          ],
        );

        const beforeDown = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'idempotency_keys'
           ORDER BY column_name`,
        );
        expect(beforeDown.rows.map((r) => r.column_name)).toContain("principal_id");

        runMigrations(url, "down 1");

        const afterDown = await pool.query<{ column_name: string; count: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'idempotency_keys'
           ORDER BY column_name`,
        );
        expect(afterDown.rows.map((r) => r.column_name)).toContain("key");
        expect(afterDown.rows.map((r) => r.column_name)).not.toContain("principal_id");
        const cacheRows = await pool.query(`SELECT COUNT(*)::int AS count FROM idempotency_keys`);
        expect(cacheRows.rows[0]?.count).toBe(0);

        runMigrations(url, "up 1");
        const afterUp = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'idempotency_keys'
           ORDER BY column_name`,
        );
        expect(afterUp.rows.map((r) => r.column_name)).toContain("principal_id");
        expect(afterUp.rows.map((r) => r.column_name)).not.toContain("key");

        runMigrations(url, "up");
        } finally {
          await pool.end();
        }
      });
    },
    120_000,
  );
});