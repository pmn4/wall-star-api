import { randomUUID } from "node:crypto";

import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const PRIVATE_GROUP_NAME_MIGRATION_TS = 1735067900000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("player private group name migration roundtrip", () => {
  it("runs 1735067900000 down and removes private group columns", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      const householdId = randomUUID();
      const playerId = randomUUID();
      try {
        await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
        await pool.query(
          `INSERT INTO player_profiles (id, household_id, display_name, is_under_13,
             private_group_name, private_group_name_source, private_group_name_visible)
           VALUES ($1::uuid, $2::uuid, 'Migration Kid', true, 'Test', 'parent', true)`,
          [playerId, householdId],
        );
      } finally {
        await pool.end();
      }

      migrateDownThroughTimestamp(url, PRIVATE_GROUP_NAME_MIGRATION_TS);
      const verifyPool = new pg.Pool({ connectionString: url });
      try {
        const cols = await verifyPool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'player_profiles'
             AND column_name LIKE 'private_group%'`,
        );
        expect(cols.rows).toHaveLength(0);
      } finally {
        await verifyPool.end();
      }
    });
  });
});
