import { getPool } from "../db.js";

/** Resolve a client game ref (UUID, slug, or client_game_id) to a games.id row. */
export async function resolveGameRef(
  gameRef: string,
): Promise<{ id: string; published: boolean } | null> {
  const pool = getPool();
  const result = await pool.query<{ id: string; published: boolean }>(
    `SELECT id::text, published
     FROM games
     WHERE id::text = $1 OR slug = $1 OR client_game_id = $1
     LIMIT 1`,
    [gameRef],
  );
  return result.rows[0] ?? null;
}