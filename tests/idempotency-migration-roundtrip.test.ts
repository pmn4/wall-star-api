import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("idempotency principal-scope migration roundtrip", () => {
  it(
    "runs migration 1735067110000 up, down, and up on a fresh database",
    async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      const beforeDown = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'idempotency_keys'
         ORDER BY column_name`,
      );
      expect(beforeDown.rows.map((r) => r.column_name)).toContain("principal_id");

      runMigrations(url, "down 1");
      const afterDown = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'idempotency_keys'
         ORDER BY column_name`,
      );
      expect(afterDown.rows.map((r) => r.column_name)).toContain("key");
      expect(afterDown.rows.map((r) => r.column_name)).not.toContain("principal_id");

      runMigrations(url, "up 1");
      const afterUp = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'idempotency_keys'
         ORDER BY column_name`,
      );
      expect(afterUp.rows.map((r) => r.column_name)).toContain("principal_id");
      expect(afterUp.rows.map((r) => r.column_name)).not.toContain("key");
      await pool.end();
    });
    },
    120_000,
  );
});