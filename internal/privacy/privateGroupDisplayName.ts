import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

import { canPublishForPlayer } from "./canPublishForPlayer.js";

export const PRIVATE_GROUP_NAME_SOURCE_PARENT = "parent";

export type PrivateGroupNameFields = {
  name: string | null;
  source: string | null;
  visible: boolean;
};

export async function loadPrivateGroupNameFieldsForPlayers(
  pool: Db,
  playerProfileIds: string[],
): Promise<Map<string, PrivateGroupNameFields>> {
  const map = new Map<string, PrivateGroupNameFields>();
  if (playerProfileIds.length === 0) {
    return map;
  }
  const res = await pool.query<{
    id: string;
    private_group_name: string | null;
    private_group_name_source: string | null;
    private_group_name_visible: boolean;
  }>(
    `SELECT id::text,
            private_group_name,
            private_group_name_source,
            private_group_name_visible
     FROM player_profiles
     WHERE id = ANY($1::uuid[])`,
    [playerProfileIds],
  );
  for (const row of res.rows) {
    map.set(row.id, {
      name: row.private_group_name,
      source: row.private_group_name_source,
      visible: row.private_group_name_visible,
    });
  }
  return map;
}

export async function isActiveCommunityMember(
  pool: Db,
  communityId: string,
  playerProfileId: string,
): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM community_memberships
     WHERE community_id = $1::uuid
       AND player_profile_id = $2::uuid
       AND left_at IS NULL
     LIMIT 1`,
    [communityId, playerProfileId],
  );
  return (res.rowCount ?? 0) > 0;
}

export function privateGroupNameWouldShow(fields: PrivateGroupNameFields | undefined): boolean {
  if (!fields) {
    return false;
  }
  return (
    fields.visible &&
    fields.source === PRIVATE_GROUP_NAME_SOURCE_PARENT &&
    typeof fields.name === "string" &&
    fields.name.trim().length > 0
  );
}

/**
 * Replace alias with parent-set name when the viewer is in the same private group,
 * the player opted in, consent passes, and the stored name is parent-sourced.
 */
export function resolvePrivateGroupOverlayName(
  aliasName: string,
  fields: PrivateGroupNameFields | undefined,
  viewerIsGroupMember: boolean,
  consentPasses: boolean,
): string {
  if (!viewerIsGroupMember || !consentPasses) {
    return aliasName;
  }
  if (!privateGroupNameWouldShow(fields)) {
    return aliasName;
  }
  return fields!.name!.trim();
}

export async function loadPublishGateByPlayer(
  pool: Db,
  playerProfileIds: string[],
): Promise<Map<string, boolean>> {
  const gates = new Map<string, boolean>();
  await Promise.all(
    playerProfileIds.map(async (playerId) => {
      gates.set(playerId, await canPublishForPlayer(pool, playerId));
    }),
  );
  return gates;
}

/** Clear stored private group name for every player in a household (consent revoke). */
export async function clearPrivateGroupNamesForHousehold(
  pool: Db,
  householdId: string,
): Promise<void> {
  await pool.query(
    `UPDATE player_profiles
     SET private_group_name_visible = false,
         private_group_name = NULL,
         private_group_name_source = NULL
     WHERE household_id = $1::uuid`,
    [householdId],
  );
}
