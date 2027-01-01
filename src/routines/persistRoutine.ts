import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { goalToDbColumns } from "./goalJson.js";
import type { ParsedRoutineBody } from "./parseRoutineBody.js";

export type InsertedRoutine = {
  id: string;
  slug: string;
};

async function insertRoutineSets(
  client: PoolClient,
  routineId: string,
  body: ParsedRoutineBody,
): Promise<void> {
  for (let position = 0; position < body.sets.length; position += 1) {
    const set = body.sets[position]!;
    const cols = goalToDbColumns(set.goal);
    await client.query(
      `INSERT INTO routine_sets (
         routine_id, position, hand, style, goal_type, target_reps, duration_seconds, streak_target
       ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)`,
      [
        routineId,
        position,
        set.hand,
        set.style,
        cols.goal_type,
        cols.target_reps,
        cols.duration_seconds,
        cols.streak_target,
      ],
    );
  }
}

export async function insertPlayerRoutine(
  pool: Pool,
  ownerPlayerProfileId: string,
  body: ParsedRoutineBody,
): Promise<InsertedRoutine> {
  const id = randomUUID();
  const slug = `priv-${id.replace(/-/g, "")}`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO routines (id, slug, title, published, owner_player_profile_id)
       VALUES ($1::uuid, $2, $3, false, $4::uuid)`,
      [id, slug, body.name, ownerPlayerProfileId],
    );
    await insertRoutineSets(client, id, body);
    await client.query("COMMIT");
    return { id, slug };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Soft-retire active sets, then insert replacements — past run rows keep old set ids. */
export async function replacePlayerRoutine(
  pool: Pool,
  routineId: string,
  body: ParsedRoutineBody,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE routines SET title = $2 WHERE id = $1::uuid`,
      [routineId, body.name],
    );
    await client.query(
      `UPDATE routine_sets SET retired_at = now()
       WHERE routine_id = $1::uuid AND retired_at IS NULL`,
      [routineId],
    );
    await insertRoutineSets(client, routineId, body);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function deletePlayerRoutine(pool: Pool, routineId: string): Promise<void> {
  await pool.query(`DELETE FROM routines WHERE id = $1::uuid`, [routineId]);
}
