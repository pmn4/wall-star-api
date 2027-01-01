import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  migrateUpThroughTimestamp,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const PLAYER_ROUTINES_MIGRATION_TS = 1735069000000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("player private routines migration roundtrip", () => {
  it("runs 1735069000000 down and removes routine_sets tables", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      try {
        const tables = await pool.query<{ tablename: string }>(
          `SELECT tablename FROM pg_tables
           WHERE schemaname = 'public' AND tablename IN ('routine_sets', 'routine_runs', 'routine_set_results')`,
        );
        expect(tables.rowCount).toBe(3);
      } finally {
        await pool.end();
      }

      migrateDownThroughTimestamp(url, PLAYER_ROUTINES_MIGRATION_TS);
      const verifyPool = new pg.Pool({ connectionString: url });
      try {
        const gone = await verifyPool.query<{ tablename: string }>(
          `SELECT tablename FROM pg_tables
           WHERE schemaname = 'public' AND tablename IN ('routine_sets', 'routine_runs', 'routine_set_results')`,
        );
        expect(gone.rowCount).toBe(0);

        const ownerCol = await verifyPool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'routines' AND column_name = 'owner_player_profile_id'`,
        );
        expect(ownerCol.rowCount).toBe(0);
      } finally {
        await verifyPool.end();
      }

      migrateUpThroughTimestamp(url, PLAYER_ROUTINES_MIGRATION_TS);
    });
  }, 120_000);
});
