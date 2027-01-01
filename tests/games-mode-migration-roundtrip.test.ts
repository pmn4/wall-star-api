import pg from "pg";

import { describe, expect, it } from "vitest";

import { requireIntegrationDatabase } from "./integrationDb.js";
import {
  migrateDownThroughTimestamp,
  runMigrations,
  withIsolatedDatabase,
} from "./migrationTestDb.js";

const GAMES_MODE_MIGRATION_TS = 1735068000000;

const baseUrl = process.env.DATABASE_URL ?? "";

describe("games mode migration roundtrip", () => {
  it("runs 1735068000000 up, down, and enforces mode check on up", async () => {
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
           WHERE table_schema = 'public' AND table_name = 'games' AND column_name = 'mode'`,
        );
        expect(col.rowCount).toBe(1);

        const defaultGame = await pool.query<{ mode: string }>(
          `INSERT INTO games (slug, title, published)
           VALUES ('mode-fixture-default', 'Mode Default Fixture', true)
           RETURNING mode`,
        );
        expect(defaultGame.rows[0]?.mode).toBe("grinder");

        const game = await pool.query<{ id: string }>(
          `INSERT INTO games (slug, title, published, mode)
           VALUES ('mode-fixture-up', 'Mode Fixture', true, 'locked_in')
           RETURNING id::text`,
        );
        const gameId = game.rows[0]!.id;

        await expect(
          pool.query(
            `UPDATE games SET mode = $2 WHERE id = $1::uuid`,
            [gameId, "not_a_mode"],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      } finally {
        await pool.end();
      }

      migrateDownThroughTimestamp(url, GAMES_MODE_MIGRATION_TS);
      const verifyPool = new pg.Pool({ connectionString: url });
      try {
        const cols = await verifyPool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'games' AND column_name = 'mode'`,
        );
        expect(cols.rows).toHaveLength(0);
      } finally {
        await verifyPool.end();
      }

      runMigrations(url, "up");
    });
  }, 120_000);
});
