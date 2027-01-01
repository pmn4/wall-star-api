import pg from "pg";

import { describe, expect, it } from "vitest";

import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import { runMigrations, withIsolatedDatabase } from "./migrationTestDb.js";

const baseUrl = process.env.DATABASE_URL ?? "";

describe("parent consent email/text migration roundtrip", () => {
  it("runs 1735067700000 up, down, and up on a fresh database", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      try {
        const table = await pool.query<{ tablename: string }>(
          `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'parent_consent_requests'`,
        );
        expect(table.rowCount).toBe(1);

        const household = await pool.query<{ id: string }>(
          `INSERT INTO households DEFAULT VALUES RETURNING id::text`,
        );
        const householdId = household.rows[0]!.id;
        await pool.query(
          `INSERT INTO parent_accounts (household_id, display_name, consent_method, consent_verified_at)
           VALUES ($1::uuid, 'Migration Fixture', 'email_plus', now())`,
          [householdId],
        );

        // Five downs: 810 private groups, 800 games mode, 790 private group name, 780 revoked, 770 email/text.
        runMigrations(url, "down 1");
        runMigrations(url, "down 1");
        runMigrations(url, "down 1");
        runMigrations(url, "down 1");
        runMigrations(url, "down 1");

        const after770Down = await pool.query<{ consent_method: string }>(
          `SELECT consent_method FROM parent_accounts WHERE household_id = $1::uuid LIMIT 1`,
          [householdId],
        );
        expect(after770Down.rows[0]?.consent_method).toBe(ConsentMethod.unverified);
      } finally {
        await pool.end();
      }

      runMigrations(url, "up");
    });
  }, 120_000);
});
