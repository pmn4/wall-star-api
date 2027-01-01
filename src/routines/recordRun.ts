import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { ApiError, ApiErrorCode } from "../errors.js";
import type { RoutineGoalType } from "./constants.js";
import type { ParsedRunBody } from "./parseRunBody.js";
import { computeNewBestsForRun, type NewBestEntry } from "./personalBests.js";
import { validateRunResultsAgainstSets } from "./validateRunResults.js";

const PG_UNIQUE_VIOLATION = "23505";

export function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === PG_UNIQUE_VIOLATION
  );
}

type ExistingRun = {
  id: string;
  routine_id: string;
  completed_at: Date | null;
};

export type RunRecordPayload = {
  run_id: string;
  new_bests: NewBestEntry[];
  idempotent: boolean;
};

async function findExistingRun(
  pool: Pool,
  playerProfileId: string,
  clientRunId: string,
): Promise<ExistingRun | null> {
  const res = await pool.query<{
    id: string;
    routine_id: string;
    completed_at: Date | null;
  }>(
    `SELECT id::text, routine_id::text, completed_at FROM routine_runs
     WHERE player_profile_id = $1::uuid AND client_run_id = $2::uuid
     LIMIT 1`,
    [playerProfileId, clientRunId],
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return row;
}

function assertExistingRunMatchesRoutine(existing: ExistingRun, routineId: string): void {
  if (existing.routine_id.toLowerCase() !== routineId.toLowerCase()) {
    throw new ApiError(ApiErrorCode.conflict, "client_run_id_reused", 409);
  }
}

async function payloadForExistingRun(
  pool: Pool,
  routineId: string,
  playerProfileId: string,
  existing: ExistingRun,
): Promise<RunRecordPayload> {
  assertExistingRunMatchesRoutine(existing, routineId);
  const new_bests = await computeNewBestsForRun(
    pool,
    routineId,
    playerProfileId,
    existing.id,
    existing.completed_at,
  );
  return { run_id: existing.id, new_bests, idempotent: true };
}

async function loadActiveSetsForRun(
  pool: Pool,
  routineId: string,
): Promise<Array<{ id: string; goal_type: RoutineGoalType }>> {
  const res = await pool.query<{ id: string; goal_type: RoutineGoalType }>(
    `SELECT id::text, goal_type FROM routine_sets
     WHERE routine_id = $1::uuid AND retired_at IS NULL ORDER BY position`,
    [routineId],
  );
  return res.rows;
}

function computeTotalElapsedMs(body: ParsedRunBody): number | null {
  if (!body.completedAt) {
    return null;
  }
  const sum = body.results.reduce((acc, r) => {
    if (r.completed && r.elapsedMs !== null) {
      return acc + r.elapsedMs;
    }
    return acc;
  }, 0);
  if (sum > 0) {
    return sum;
  }
  const wall = body.completedAt.getTime() - body.startedAt.getTime();
  return wall >= 0 ? wall : 0;
}

async function insertRun(
  client: PoolClient,
  routineId: string,
  playerProfileId: string,
  body: ParsedRunBody,
): Promise<string> {
  const runId = randomUUID();
  const totalElapsedMs = computeTotalElapsedMs(body);
  await client.query(
    `INSERT INTO routine_runs (
       id, routine_id, player_profile_id, started_at, completed_at, total_elapsed_ms, client_run_id
     ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::uuid)`,
    [
      runId,
      routineId,
      playerProfileId,
      body.startedAt,
      body.completedAt,
      totalElapsedMs,
      body.clientRunId,
    ],
  );
  for (const result of body.results) {
    await client.query(
      `INSERT INTO routine_set_results (
         run_id, routine_set_id, elapsed_ms, reps, longest_streak, completed
       ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
      [
        runId,
        result.routineSetId,
        result.elapsedMs,
        result.reps,
        result.longestStreak,
        result.completed,
      ],
    );
  }
  return runId;
}

export async function recordRoutineRun(
  pool: Pool,
  routineId: string,
  playerProfileId: string,
  body: ParsedRunBody,
): Promise<RunRecordPayload> {
  const existing = await findExistingRun(pool, playerProfileId, body.clientRunId);
  if (existing) {
    return payloadForExistingRun(pool, routineId, playerProfileId, existing);
  }

  const activeSets = await loadActiveSetsForRun(pool, routineId);
  if (activeSets.length === 0) {
    throw new ApiError(ApiErrorCode.validation, "Routine has no recordable sets", 400);
  }
  validateRunResultsAgainstSets(activeSets, body.results);

  const client = await pool.connect();
  let runId: string;
  try {
    await client.query("BEGIN");
    runId = await insertRun(client, routineId, playerProfileId, body);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    if (isPgUniqueViolation(err)) {
      const raced = await findExistingRun(pool, playerProfileId, body.clientRunId);
      if (raced) {
        return payloadForExistingRun(pool, routineId, playerProfileId, raced);
      }
    }
    throw err;
  } finally {
    client.release();
  }

  const new_bests = await computeNewBestsForRun(
    pool,
    routineId,
    playerProfileId,
    runId,
    body.completedAt,
  );
  return { run_id: runId, new_bests, idempotent: false };
}
