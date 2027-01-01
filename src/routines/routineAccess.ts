import type { Pool } from "pg";

export type RoutineOwnerRow = {
  id: string;
  owner_player_profile_id: string | null;
  published: boolean;
};

/** System routine = no owner; visible when published. Player routine = owner match only. */
export async function loadRoutineAccessRow(
  pool: Pool,
  routineId: string,
): Promise<RoutineOwnerRow | null> {
  const res = await pool.query<RoutineOwnerRow>(
    `SELECT id::text, owner_player_profile_id::text, published
     FROM routines WHERE id = $1::uuid LIMIT 1`,
    [routineId],
  );
  return res.rows[0] ?? null;
}

export function canViewRoutine(row: RoutineOwnerRow, viewerPlayerProfileId: string | null): boolean {
  if (row.owner_player_profile_id === null) {
    return row.published;
  }
  if (!viewerPlayerProfileId) {
    return false;
  }
  return row.owner_player_profile_id.toLowerCase() === viewerPlayerProfileId.toLowerCase();
}

export function isPlayerOwned(row: RoutineOwnerRow): boolean {
  return row.owner_player_profile_id !== null;
}
