import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  branchOnlyMigrationBasenames,
  materializeOriginMainMigrationsDir,
  NEXT_MIGRATION_TIMESTAMP_FLOOR,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("idempotency branch migration upgrade from main", () => {
  it(
    "migrates origin/main fully, then applies branch-only migrations without error",
    async () => {
      const ready = await requireIntegrationDatabase();
      if (!ready || !baseUrl) {
        return;
      }

      const mainMigrationsDir = materializeOriginMainMigrationsDir();
      const branchOnly = branchOnlyMigrationBasenames();
      for (const name of branchOnly) {
        const timestamp = Number(name.split("_")[0]);
        expect(timestamp).toBeGreaterThanOrEqual(NEXT_MIGRATION_TIMESTAMP_FLOOR);
      }

      await withIsolatedDatabase(baseUrl, async (url) => {
        runMigrations(url, "up", mainMigrationsDir);

        const pool = new pg.Pool({ connectionString: url });
        const atMain = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'idempotency_keys'
           ORDER BY column_name`,
        );
        expect(atMain.rows.map((r) => r.column_name)).toContain("principal_id");

        const appliedOnMain = await pool.query<{ name: string }>(
          `SELECT name FROM pgmigrations ORDER BY run_on`,
        );
        const mainCount = appliedOnMain.rowCount ?? 0;
        expect(mainCount).toBeGreaterThan(0);

        runMigrations(url, "up");

        const appliedAfterBranch = await pool.query<{ name: string }>(
          `SELECT name FROM pgmigrations ORDER BY run_on`,
        );
        expect(appliedAfterBranch.rowCount).toBe(mainCount + branchOnly.length);

        for (const basename of branchOnly) {
          expect(appliedAfterBranch.rows.some((row) => row.name === basename.replace(/\.cjs$/, ""))).toBe(
            true,
          );
        }

        runMigrations(url, "up");
        await pool.end();
      });
    },
    120_000,
  );
});