import type { Pool } from "pg";

import type { RoutinePhaseRow } from "../bootstrap/loadCatalog.js";
import { goalFromDbRow, goalToApi } from "./goalJson.js";
import type { RoutineStyle } from "./constants.js";

export type ApiRoutineSet = {
  id: string;
  position: number;
  hand: string;
  style: RoutineStyle;
  goal: ReturnType<typeof goalToApi>;
};

type PlayerSetRow = {
  id: string;
  position: number;
  hand: string;
  style: RoutineStyle;
  goal_type: "for_time" | "max_reps" | "streak";
  target_reps: number | null;
  duration_seconds: number | null;
  streak_target: number | null;
};

async function loadActiveSets(pool: Pool, routineId: string): Promise<ApiRoutineSet[]> {
  const res = await pool.query<PlayerSetRow>(
    `SELECT id::text, position, hand, style,
            goal_type, target_reps, duration_seconds, streak_target
     FROM routine_sets
     WHERE routine_id = $1::uuid AND retired_at IS NULL
     ORDER BY position`,
    [routineId],
  );
  return res.rows.map((row) => ({
    id: row.id,
    position: row.position,
    hand: row.hand,
    style: row.style,
    goal: goalToApi(
      goalFromDbRow({
        goal_type: row.goal_type,
        target_reps: row.target_reps,
        duration_seconds: row.duration_seconds,
        streak_target: row.streak_target,
      }),
    ),
  }));
}

async function loadSystemPhases(pool: Pool, routineId: string): Promise<RoutinePhaseRow[]> {
  const res = await pool.query<RoutinePhaseRow>(
    `SELECT id::text, phase_index, title, duration_seconds, cue_text
     FROM routine_phases
     WHERE routine_id = $1::uuid
     ORDER BY phase_index`,
    [routineId],
  );
  return res.rows;
}

export async function buildPlayerRoutineDetail(
  pool: Pool,
  routineId: string,
  name: string,
): Promise<{ id: string; name: string; owner: "me"; sets: ApiRoutineSet[] }> {
  const sets = await loadActiveSets(pool, routineId);
  return { id: routineId, name, owner: "me", sets };
}

export async function buildSystemRoutineDetail(
  pool: Pool,
  routineId: string,
  name: string,
  slug: string,
): Promise<{
  id: string;
  name: string;
  owner: "system";
  slug: string;
  phases: RoutinePhaseRow[];
}> {
  const phases = await loadSystemPhases(pool, routineId);
  return { id: routineId, name, owner: "system", slug, phases };
}

export async function listSystemRoutinesForApi(pool: Pool): Promise<
  Array<{
    id: string;
    name: string;
    owner: "system";
    slug: string;
    phases: RoutinePhaseRow[];
  }>
> {
  const res = await pool.query<{ id: string; title: string; slug: string }>(
    `SELECT id::text, title, slug FROM routines
     WHERE owner_player_profile_id IS NULL AND published = true
     ORDER BY title`,
  );
  const out = [];
  for (const row of res.rows) {
    out.push(await buildSystemRoutineDetail(pool, row.id, row.title, row.slug));
  }
  return out;
}

export async function listPlayerRoutinesForApi(
  pool: Pool,
  playerProfileId: string,
): Promise<Array<{ id: string; name: string; owner: "me"; sets: ApiRoutineSet[] }>> {
  const res = await pool.query<{ id: string; title: string }>(
    `SELECT id::text, title FROM routines
     WHERE owner_player_profile_id = $1::uuid
     ORDER BY created_at DESC`,
    [playerProfileId],
  );
  const out = [];
  for (const row of res.rows) {
    out.push(await buildPlayerRoutineDetail(pool, row.id, row.title));
  }
  return out;
}

export { loadActiveSets };
