import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

/** Active squad row: joined and not left. */
export async function isActiveCommunityMember(
  db: Db,
  communityId: string,
  playerProfileId: string,
): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM community_memberships
     WHERE community_id = $1::uuid
       AND player_profile_id = $2::uuid
       AND left_at IS NULL
     LIMIT 1`,
    [communityId, playerProfileId],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Active membership community ids for one player (single query; use for is_member on list/detail). */
export async function loadActiveMembershipCommunityIds(
  db: Db,
  playerProfileId: string,
): Promise<Set<string>> {
  const res = await db.query<{ community_id: string }>(
    `SELECT community_id::text
     FROM community_memberships
     WHERE player_profile_id = $1::uuid
       AND left_at IS NULL`,
    [playerProfileId],
  );
  return new Set(res.rows.map((row) => row.community_id));
}
