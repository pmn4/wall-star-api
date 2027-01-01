import { randomUUID } from "node:crypto";

import pg from "pg";

import { afterEach, describe, expect, it } from "vitest";

import { canPublishForPlayer } from "../internal/privacy/canPublishForPlayer.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";
import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const PARENT_CONSENT_REVOKED_MIGRATION_TS = 1735067800000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("parent consent revoked migration roundtrip", () => {
  afterEach(() => {
    delete process.env.ALLOW_UNVERIFIED_U13_CONSENT;
  });

  it("runs 1735067800000 down mapping revoked to legacy_stub_unverified and blocking publish with flag on", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      runMigrations(url, "up");
      const pool = new pg.Pool({ connectionString: url });
      let householdId = "";
      let playerProfileId = "";
      try {
        const household = await pool.query<{ id: string }>(
          `INSERT INTO households DEFAULT VALUES RETURNING id::text`,
        );
        householdId = household.rows[0]!.id;
        playerProfileId = randomUUID();
        await pool.query(
          `INSERT INTO parent_accounts (household_id, display_name, consent_method, consent_revoked_at)
           VALUES ($1::uuid, 'Revoked Fixture', $2, now())`,
          [householdId, ConsentMethod.revoked],
        );
        await pool.query(
          `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
           VALUES ($1::uuid, $2::uuid, 'Rollback Kid', true)`,
          [playerProfileId, householdId],
        );
      } finally {
        await pool.end();
      }

      migrateDownThroughTimestamp(url, PARENT_CONSENT_REVOKED_MIGRATION_TS);

       const poolAfter = new pg.Pool({ connectionString: url });
      try {
        const method = await poolAfter.query<{ consent_method: string }>(
          `SELECT consent_method FROM parent_accounts WHERE household_id = $1::uuid LIMIT 1`,
          [householdId],
        );
        expect(method.rows[0]?.consent_method).toBe(ConsentMethod.legacyStubUnverified);

        process.env.ALLOW_UNVERIFIED_U13_CONSENT = "true";
        expect(await canPublishForPlayer(poolAfter, playerProfileId)).toBe(false);
      } finally {
        await poolAfter.end();
      }

      runMigrations(url, "up");
    });
  }, 120_000);
});
