import type { Pool } from "pg";

import type { RoutineGoalType } from "./constants.js";

export type SetBestJson = {
  routine_set_id: string;
  goal_type: RoutineGoalType;
  best: { elapsed_ms?: number; reps?: number; longest_streak?: number } | null;
  run_id: string | null;
  achieved_at: string | null;
};

export type RoutineBestJson = {
  total_elapsed_ms: number;
  run_id: string;
  achieved_at: string;
} | null;

export type NewBestEntry =
  | {
      scope: "set";
      routine_set_id: string;
      goal_type: RoutineGoalType;
      best: { elapsed_ms?: number; reps?: number; longest_streak?: number };
      run_id: string;
      achieved_at: string;
    }
  | {
      scope: "routine";
      total_elapsed_ms: number;
      run_id: string;
      achieved_at: string;
    };

async function loadSetIdsForBests(pool: Pool, routineId: string): Promise<
  Array<{ id: string; goal_type: RoutineGoalType }>
> {
  const res = await pool.query<{ id: string; goal_type: RoutineGoalType }>(
    `SELECT rs.id::text, rs.goal_type
     FROM routine_sets rs
     WHERE rs.routine_id = $1::uuid
       AND (
         rs.retired_at IS NULL
         OR EXISTS (
           SELECT 1 FROM routine_set_results rsr
           JOIN routine_runs rr ON rr.id = rsr.run_id
           WHERE rsr.routine_set_id = rs.id AND rr.routine_id = $1::uuid
         )
       )
     GROUP BY rs.id, rs.goal_type
     ORDER BY MIN(rs.position)`,
    [routineId],
  );
  return res.rows;
}

async function bestForSet(
  pool: Pool,
  playerProfileId: string,
  setId: string,
  goalType: RoutineGoalType,
): Promise<SetBestJson> {
  let sql = "";
  switch (goalType) {
    case "for_time":
      sql = `
        SELECT rsr.elapsed_ms::text AS v, rr.id::text AS run_id,
               COALESCE(rr.completed_at, rr.created_at) AS achieved_at
        FROM routine_set_results rsr
        JOIN routine_runs rr ON rr.id = rsr.run_id
        WHERE rsr.routine_set_id = $1::uuid
          AND rr.player_profile_id = $2::uuid
          AND rsr.completed = true
          AND rsr.elapsed_ms IS NOT NULL
        ORDER BY rsr.elapsed_ms ASC, COALESCE(rr.completed_at, rr.created_at) ASC
        LIMIT 1`;
      break;
    case "max_reps":
      sql = `
        SELECT rsr.reps::text AS v, rr.id::text AS run_id,
               COALESCE(rr.completed_at, rr.created_at) AS achieved_at
        FROM routine_set_results rsr
        JOIN routine_runs rr ON rr.id = rsr.run_id
        WHERE rsr.routine_set_id = $1::uuid
          AND rr.player_profile_id = $2::uuid
          AND rsr.completed = true
          AND rsr.reps IS NOT NULL
        ORDER BY rsr.reps DESC, COALESCE(rr.completed_at, rr.created_at) ASC
        LIMIT 1`;
      break;
    case "streak":
      sql = `
        SELECT rsr.longest_streak::text AS v, rr.id::text AS run_id,
               COALESCE(rr.completed_at, rr.created_at) AS achieved_at
        FROM routine_set_results rsr
        JOIN routine_runs rr ON rr.id = rsr.run_id
        WHERE rsr.routine_set_id = $1::uuid
          AND rr.player_profile_id = $2::uuid
          AND rsr.completed = true
          AND rsr.longest_streak IS NOT NULL
        ORDER BY rsr.longest_streak DESC, COALESCE(rr.completed_at, rr.created_at) ASC
        LIMIT 1`;
      break;
    default: {
      const _exhaustive: never = goalType;
      throw new Error(String(_exhaustive));
    }
  }
  const res = await pool.query<{ v: string; run_id: string; achieved_at: Date }>(sql, [
    setId,
    playerProfileId,
  ]);
  const row = res.rows[0];
  if (!row) {
    return { routine_set_id: setId, goal_type: goalType, best: null, run_id: null, achieved_at: null };
  }
  const achievedAt = row.achieved_at.toISOString();
  const num = Number(row.v);
  switch (goalType) {
    case "for_time":
      return {
        routine_set_id: setId,
        goal_type: goalType,
        best: { elapsed_ms: num },
        run_id: row.run_id,
        achieved_at: achievedAt,
      };
    case "max_reps":
      return {
        routine_set_id: setId,
        goal_type: goalType,
        best: { reps: num },
        run_id: row.run_id,
        achieved_at: achievedAt,
      };
    case "streak":
      return {
        routine_set_id: setId,
        goal_type: goalType,
        best: { longest_streak: num },
        run_id: row.run_id,
        achieved_at: achievedAt,
      };
    default: {
      const _exhaustive: never = goalType;
      throw new Error(String(_exhaustive));
    }
  }
}

/** Routine best = minimum total_elapsed_ms among runs with every set result completed. */
async function loadRoutineBest(
  pool: Pool,
  routineId: string,
  playerProfileId: string,
): Promise<RoutineBestJson> {
  const res = await pool.query<{
    total_elapsed_ms: string;
    run_id: string;
    completed_at: Date;
  }>(
    `SELECT rr.total_elapsed_ms::text, rr.id::text AS run_id, rr.completed_at
     FROM routine_runs rr
     WHERE rr.routine_id = $1::uuid
       AND rr.player_profile_id = $2::uuid
       AND rr.completed_at IS NOT NULL
       AND rr.total_elapsed_ms IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM routine_set_results x WHERE x.run_id = rr.id AND x.completed = false
       )
       AND EXISTS (SELECT 1 FROM routine_set_results x2 WHERE x2.run_id = rr.id)
     ORDER BY rr.total_elapsed_ms ASC, rr.completed_at ASC
     LIMIT 1`,
    [routineId, playerProfileId],
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return {
    total_elapsed_ms: Number(row.total_elapsed_ms),
    run_id: row.run_id,
    achieved_at: row.completed_at.toISOString(),
  };
}

export async function loadRoutineBests(
  pool: Pool,
  routineId: string,
  playerProfileId: string,
): Promise<{ routine_best: RoutineBestJson; set_bests: SetBestJson[] }> {
  const sets = await loadSetIdsForBests(pool, routineId);
  const set_bests = await Promise.all(
    sets.map((s) => bestForSet(pool, playerProfileId, s.id, s.goal_type)),
  );
  const routine_best = await loadRoutineBest(pool, routineId, playerProfileId);
  return { routine_best, set_bests };
}

/** Compare bests after a run against prior state excluding the new run id. */
export async function computeNewBestsForRun(
  pool: Pool,
  routineId: string,
  playerProfileId: string,
  runId: string,
  runCompletedAt: Date | null,
): Promise<NewBestEntry[]> {
  const entries: NewBestEntry[] = [];
  const sets = await loadSetIdsForBests(pool, routineId);

  for (const set of sets) {
    const best = await bestForSet(pool, playerProfileId, set.id, set.goal_type);
    if (best.run_id !== runId || !best.best) {
      continue;
    }
    const previous = await pool.query<{ v: string | null }>(
      set.goal_type === "for_time"
        ? `SELECT MIN(rsr.elapsed_ms)::text AS v FROM routine_set_results rsr
           JOIN routine_runs rr ON rr.id = rsr.run_id
           WHERE rsr.routine_set_id = $1::uuid AND rr.player_profile_id = $2::uuid
             AND rr.id <> $3::uuid AND rsr.completed = true AND rsr.elapsed_ms IS NOT NULL`
        : set.goal_type === "max_reps"
          ? `SELECT MAX(rsr.reps)::text AS v FROM routine_set_results rsr
           JOIN routine_runs rr ON rr.id = rsr.run_id
           WHERE rsr.routine_set_id = $1::uuid AND rr.player_profile_id = $2::uuid
             AND rr.id <> $3::uuid AND rsr.completed = true AND rsr.reps IS NOT NULL`
          : `SELECT MAX(rsr.longest_streak)::text AS v FROM routine_set_results rsr
           JOIN routine_runs rr ON rr.id = rsr.run_id
           WHERE rsr.routine_set_id = $1::uuid AND rr.player_profile_id = $2::uuid
             AND rr.id <> $3::uuid AND rsr.completed = true AND rsr.longest_streak IS NOT NULL`,
      [set.id, playerProfileId, runId],
    );
    const prevVal = previous.rows[0]?.v !== null && previous.rows[0]?.v !== undefined
      ? Number(previous.rows[0].v)
      : null;
    const curVal =
      set.goal_type === "for_time"
        ? best.best.elapsed_ms!
        : set.goal_type === "max_reps"
          ? best.best.reps!
          : best.best.longest_streak!;
    const improved =
      prevVal === null ||
      (set.goal_type === "for_time" ? curVal < prevVal : curVal > prevVal);
    if (!improved) {
      continue;
    }
    entries.push({
      scope: "set",
      routine_set_id: set.id,
      goal_type: set.goal_type,
      best: best.best,
      run_id: runId,
      achieved_at: best.achieved_at ?? runCompletedAt?.toISOString() ?? new Date().toISOString(),
    });
  }

  if (runCompletedAt) {
    const current = await loadRoutineBest(pool, routineId, playerProfileId);
    if (current?.run_id === runId) {
      const prevBest = await pool.query<{ v: string | null }>(
        `SELECT MIN(total_elapsed_ms)::text AS v FROM routine_runs
         WHERE routine_id = $1::uuid AND player_profile_id = $2::uuid
           AND id <> $3::uuid AND completed_at IS NOT NULL AND total_elapsed_ms IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM routine_set_results x WHERE x.run_id = routine_runs.id AND x.completed = false
           )`,
        [routineId, playerProfileId, runId],
      );
      const prevMs =
        prevBest.rows[0]?.v !== null && prevBest.rows[0]?.v !== undefined
          ? Number(prevBest.rows[0].v)
          : null;
      if (prevMs === null || current.total_elapsed_ms < prevMs) {
        entries.push({
          scope: "routine",
          total_elapsed_ms: current.total_elapsed_ms,
          run_id: runId,
          achieved_at: current.achieved_at,
        });
      }
    }
  }

  return entries;
}
