import { randomUUID } from "node:crypto";

import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  migrateUpThroughTimestamp,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const MULTI_PLAYER_DEVICE_MIGRATION_TS = 1735069100000;
const PARENT_LINK_MIGRATION_TS = 1735067600000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("multi-player device credentials migration roundtrip", () => {
  it("1735069100000 up preserves existing credential rows", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      migrateUpThroughTimestamp(url, PARENT_LINK_MIGRATION_TS);
      const pool = new pg.Pool({ connectionString: url });
      const householdId = randomUUID();
      const playerId = randomUUID();
      const installId = randomUUID();
      const tokenHash = "c".repeat(64);
      try {
        await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
        await pool.query(
          `INSERT INTO player_profiles (id, household_id, display_name, is_under_13, age_source)
           VALUES ($1::uuid, $2::uuid, 'Theo', false, 'self_declared')`,
          [playerId, householdId],
        );
        await pool.query(
          `INSERT INTO device_credentials (household_id, player_profile_id, token_hash, device_install_id)
           VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
          [householdId, playerId, tokenHash, installId],
        );

        migrateUpThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS);

        const after = await pool.query<{ token_hash: string; revoked_at: Date | null }>(
          `SELECT token_hash, revoked_at FROM device_credentials WHERE token_hash = $1`,
          [tokenHash],
        );
        expect(after.rowCount).toBe(1);
        expect(after.rows[0]?.revoked_at).toBeNull();
      } finally {
        await pool.end();
      }
    });
  }, 180_000);

  it("down 1735069100000 fails when multiple active credentials share an install", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      migrateUpThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS);
      const pool = new pg.Pool({ connectionString: url });
      const householdId = randomUUID();
      const playerA = randomUUID();
      const playerB = randomUUID();
      const installId = randomUUID();
      try {
        await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
        await pool.query(
          `INSERT INTO player_profiles (id, household_id, display_name, is_under_13, age_source)
           VALUES ($1::uuid, $3::uuid, 'Theo', false, 'self_declared'),
                  ($2::uuid, $3::uuid, 'Mia', false, 'self_declared')`,
          [playerA, playerB, householdId],
        );
        await pool.query(
          `INSERT INTO device_credentials (household_id, player_profile_id, token_hash, device_install_id)
           VALUES ($1::uuid, $2::uuid, $4, $6::uuid), ($1::uuid, $3::uuid, $5, $6::uuid)`,
          [householdId, playerA, playerB, "a".repeat(64), "b".repeat(64), installId],
        );

        expect(() => migrateDownThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS)).toThrow();
      } finally {
        await pool.end();
      }
    });
  }, 180_000);

  it("down 1735069100000 succeeds with at most one active credential per install", async () => {
    const ready = await requireIntegrationDatabase();
    if (!ready || !baseUrl) {
      return;
    }

    await withIsolatedDatabase(baseUrl, async (url) => {
      migrateUpThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS);
      expect(() => migrateDownThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS)).not.toThrow();
      migrateUpThroughTimestamp(url, MULTI_PLAYER_DEVICE_MIGRATION_TS);
    });
  }, 180_000);
});
