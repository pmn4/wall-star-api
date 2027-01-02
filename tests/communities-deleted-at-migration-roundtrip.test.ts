import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const COMMUNITIES_DELETED_AT_MIGRATION_TS = 1735069200000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("communities deleted_at migration roundtrip", () => {
  it("runs 1735069200000 up, down, and back up", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      try {
        const col = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'communities' AND column_name = 'deleted_at'`,
        );
        expect(col.rowCount).toBe(1);
      } finally {
        await pool.end();
      }

      migrateDownThroughTimestamp(url, COMMUNITIES_DELETED_AT_MIGRATION_TS);
      const verifyPool = new pg.Pool({ connectionString: url });
      try {
        const cols = await verifyPool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'communities' AND column_name = 'deleted_at'`,
        );
        expect(cols.rows).toHaveLength(0);
      } finally {
        await verifyPool.end();
      }

      runMigrations(url, "up");
    });
  }, 120_000);
});
