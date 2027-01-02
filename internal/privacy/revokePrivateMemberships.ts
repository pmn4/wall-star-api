import type { PoolClient } from "pg";

/** Ends active private challenge/team memberships for under-13 players in a household. */
export async function endUnder13PrivateGroupMembershipsForHousehold(
  client: PoolClient,
  householdId: string,
): Promise<void> {
  await client.query(
    `UPDATE community_memberships cm
     SET left_at = now()
     FROM communities c, player_profiles pp
     WHERE cm.community_id = c.id
       AND pp.id = cm.player_profile_id
       AND cm.left_at IS NULL
       AND c.visibility = 'private'
       AND c.kind IN ('challenge', 'team')
       AND c.deleted_at IS NULL
       AND pp.household_id = $1::uuid
       AND pp.is_under_13 = true`,
    [householdId],
  );
}
