import pg from "pg";

import { describe, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("parent consent revoked migration roundtrip", () => {
  it("runs 1735067800000 up, down, and up with revoked rows on a fresh database", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      try {
        const household = await pool.query<{ id: string }>(
          `INSERT INTO households DEFAULT VALUES RETURNING id::text`,
        );
        const householdId = household.rows[0]!.id;
        await pool.query(
          `INSERT INTO parent_accounts (household_id, display_name, consent_method, consent_revoked_at)
           VALUES ($1::uuid, 'Revoked Fixture', 'revoked', now())`,
          [householdId],
        );
        await pool.query(
          `INSERT INTO parent_accounts (household_id, display_name, consent_method, consent_verified_at)
           VALUES ($1::uuid, 'Email Fixture', 'text_plus', now())`,
          [householdId],
        );
      } finally {
        await pool.end();
      }

      runMigrations(url, "down 1");
      runMigrations(url, "up 1");
    });
  }, 120_000);
});
