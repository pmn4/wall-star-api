import { getPool } from "../db.js";

/** Resolve a client community ref (UUID or slug) to a communities.id row. */
export async function resolveCommunityRef(
  communityRef: string,
): Promise<{ id: string; slug: string; name: string } | null> {
  const pool = getPool();
  const result = await pool.query<{ id: string; slug: string; name: string }>(
    `SELECT id::text, slug, name
     FROM communities
     WHERE id::text = $1 OR slug = $1
     LIMIT 1`,
    [communityRef],
  );
  return result.rows[0] ?? null;
}