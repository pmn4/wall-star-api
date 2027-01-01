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
