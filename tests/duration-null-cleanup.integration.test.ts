import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getPool } from "../src/db.js";
import { requireIntegrationDatabase } from "./integrationDb.js";

const execFileAsync = promisify(execFile);
const SCRIPT = "scripts/data/2026-12-duration-null-cleanup.ts";
const REPO_ROOT = new URL("..", import.meta.url).pathname;

async function runCleanupScript(args: string[] = []): Promise<string> {
  const { stdout } = await execFileAsync(
    "npx",
    ["tsx", SCRIPT, ...args],
  {
    cwd: REPO_ROOT,
    env: process.env,
  });
  return stdout;
}

describe("duration null cleanup script (integration)", () => {
  let skip = true;
  const clientSetIds: string[] = [];
  const setRecordIds: string[] = [];
  let sessionId: string | undefined;
  let playerId: string | undefined;
  let householdId: string | undefined;
  let flagFalseId: string;
  let flagTrueId: string;
  let flagMissingId: string;
  let nullDurationId: string;

  beforeAll(async () => {
    skip = !(await requireIntegrationDatabase());
    if (skip) {
      return;
    }

    const pool = getPool();
    const gameId = (
      await pool.query<{ id: string }>(
        `SELECT id::text AS id FROM games
         WHERE client_game_id = 'game-team-wed' OR slug = 'game-team-wed'
         LIMIT 1`,
      )
    ).rows[0]?.id;
    if (!gameId) {
      throw new Error("seed game game-team-wed (client_game_id) missing");
    }

    householdId = randomUUID();
    playerId = randomUUID();
    await pool.query(`INSERT INTO households (id) VALUES ($1::uuid)`, [householdId]);
    await pool.query(
      `INSERT INTO player_profiles (id, household_id, display_name, is_under_13)
       VALUES ($1::uuid, $2::uuid, 'Cleanup Fixture', false)`,
      [playerId, householdId],
    );
    sessionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO game_sessions (game_id, player_profile_id) VALUES ($1::uuid, $2::uuid) RETURNING id::text AS id`,
        [gameId, playerId],
      )
    ).rows[0]?.id;
    if (!sessionId) {
      throw new Error("failed to create game session");
    }

    const insert = async (
      clientSetId: string,
      duration: number | null,
      metadata: Record<string, unknown>,
    ): Promise<string> => {
      clientSetIds.push(clientSetId);
      const row = await pool.query<{ id: string }>(
        `INSERT INTO set_records (
           client_set_id, game_session_id, rep_count, duration_seconds, metadata
         ) VALUES ($1::uuid, $2::uuid, 3, $3, $4::jsonb)
         RETURNING id::text AS id`,
        [clientSetId, sessionId, duration, JSON.stringify(metadata)],
      );
      const id = row.rows[0]?.id;
      if (!id) {
        throw new Error("insert set_record failed");
      }
      setRecordIds.push(id);
      return id;
    };

    flagFalseId = await insert(randomUUID(), 60, { duration_client_provided: false });
    flagTrueId = await insert(randomUUID(), 60, { duration_client_provided: true });
    flagMissingId = await insert(randomUUID(), 60, {});
    nullDurationId = await insert(randomUUID(), null, { duration_client_provided: false });
  });

  afterAll(async () => {
    if (skip) {
      return;
    }
    const pool = getPool();
    if (setRecordIds.length > 0) {
      await pool.query(
        `DELETE FROM set_records_duration_cleanup_backup WHERE set_record_id = ANY($1::uuid[])`,
        [setRecordIds],
      ).catch(() => {
        /* backup table may not exist */
      });
      await pool.query(`DELETE FROM set_records WHERE id = ANY($1::uuid[])`, [setRecordIds]);
    }
    if (sessionId) {
      await pool.query(`DELETE FROM game_sessions WHERE id = $1::uuid`, [sessionId]);
    }
    if (playerId) {
      await pool.query(`DELETE FROM player_profiles WHERE id = $1::uuid`, [playerId]);
    }
    if (householdId) {
      await pool.query(`DELETE FROM households WHERE id = $1::uuid`, [householdId]);
    }
  });

  async function durationFor(id: string): Promise<number | null> {
    const pool = getPool();
    const row = await pool.query<{ duration_seconds: number | null }>(
      `SELECT duration_seconds FROM set_records WHERE id = $1::uuid`,
      [id],
    );
    return row.rows[0]?.duration_seconds ?? null;
  }

  it("dry run reports counts and changes no rows", async () => {
    if (skip) {
      return;
    }
    const beforeFalse = await durationFor(flagFalseId);
    const out = await runCleanupScript();
    expect(out).toMatch(/rows_to_clean=\d+/);
    expect(out).toMatch(/rows_duration_60_flag_missing=\d+/);
    expect(await durationFor(flagFalseId)).toBe(beforeFalse);
    expect(await durationFor(flagTrueId)).toBe(60);
    expect(await durationFor(flagMissingId)).toBe(60);
    expect(await durationFor(nullDurationId)).toBeNull();
  });

  it("apply nulls only flag-false rows; revert restores; second apply is no-op", async () => {
    if (skip) {
      return;
    }

    const apply1 = await runCleanupScript(["--apply"]);
    expect(apply1).toMatch(/rows_updated=1/);
    expect(await durationFor(flagFalseId)).toBeNull();
    expect(await durationFor(flagTrueId)).toBe(60);
    expect(await durationFor(flagMissingId)).toBe(60);

    const apply2 = await runCleanupScript(["--apply"]);
    expect(apply2).toMatch(/rows_updated=0/);
    expect(await durationFor(flagFalseId)).toBeNull();

    const revert1 = await runCleanupScript(["--revert"]);
    expect(revert1).toMatch(/rows_restored=1/);
    expect(await durationFor(flagFalseId)).toBe(60);

    const revert2 = await runCleanupScript(["--revert"]);
    expect(revert2).toMatch(/rows_restored=0/);
    expect(await durationFor(flagFalseId)).toBe(60);
  });
});