import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("parent link + consent migration roundtrip", () => {
  it("runs 1735067600000 up, down, and up on a fresh database", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      try {
        const tables = await pool.query<{ tablename: string }>(
          `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
           AND tablename IN ('household_link_codes', 'parent_credentials')
           ORDER BY tablename`,
        );
        expect(tables.rows.map((r) => r.tablename)).toEqual(["household_link_codes", "parent_credentials"]);

        const idx = await pool.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes
           WHERE tablename = 'parent_accounts' AND indexdef LIKE '%consent_method%'`,
        );
        expect(idx.rowCount).toBeGreaterThan(0);
      } finally {
        await pool.end();
      }

      runMigrations(url, "down 1");
      runMigrations(url, "up 1");
    });
  }, 120_000);
});