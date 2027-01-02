import type { Pool, PoolClient } from "pg";

import { isActiveCommunityMember } from "./activeMembership.js";
import { COMMUNITY_NOT_DELETED_SQL } from "./communitySql.js";

type Db = Pool | PoolClient;

export type CommunityAccessRow = {
  id: string;
  slug: string;
  name: string;
  kind: string;
  visibility: string;
  owner_player_profile_id: string | null;
  coach_parent_account_id: string | null;
};

/** Lock an active community row before invite/approval locks (pairs with delete FOR UPDATE). */
export async function lockActiveCommunityForShare(
  db: Db,
  communityId: string,
): Promise<boolean> {
  const res = await db.query(
    `SELECT id FROM communities
     WHERE id = $1::uuid AND ${COMMUNITY_NOT_DELETED_SQL}
     FOR SHARE`,
    [communityId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function loadCommunityAccessRow(
  db: Db,
  communityId: string,
): Promise<CommunityAccessRow | null> {
  const res = await db.query<CommunityAccessRow>(
    `SELECT id::text, slug, name, kind, visibility,
            owner_player_profile_id::text,
            coach_parent_account_id::text
     FROM communities
     WHERE id = $1::uuid
       AND ${COMMUNITY_NOT_DELETED_SQL}
     LIMIT 1`,
    [communityId],
  );
  return res.rows[0] ?? null;
}

export async function viewerMaySeeCommunity(
  db: Db,
  community: Pick<CommunityAccessRow, "id" | "visibility">,
  viewerPlayerProfileId: string | null,
): Promise<boolean> {
  if (community.visibility !== "private") {
    return true;
  }
  if (!viewerPlayerProfileId) {
    return false;
  }
  return isActiveCommunityMember(db, community.id, viewerPlayerProfileId);
}

export async function loadActiveMembershipRole(
  db: Db,
  communityId: string,
  playerProfileId: string,
): Promise<string | null> {
  const res = await db.query<{ role: string }>(
    `SELECT role FROM community_memberships
     WHERE community_id = $1::uuid
       AND player_profile_id = $2::uuid
       AND left_at IS NULL
     LIMIT 1`,
    [communityId, playerProfileId],
  );
  return res.rows[0]?.role ?? null;
}

export async function isCommunityOwnerOrCoachForDevice(
  db: Db,
  community: CommunityAccessRow,
  playerProfileId: string,
): Promise<boolean> {
  if (community.owner_player_profile_id === playerProfileId) {
    return true;
  }
  const role = await loadActiveMembershipRole(db, community.id, playerProfileId);
  return role === "owner";
}

export async function isCommunityCoachParent(
  db: Db,
  community: CommunityAccessRow,
  parentAccountId: string,
): Promise<boolean> {
  return community.coach_parent_account_id === parentAccountId;
}

/** Owner (player) or coach (parent) may create community-scoped invites. */
export async function mayCreateCommunityInvite(
  db: Db,
  community: CommunityAccessRow,
  opts: { playerProfileId?: string; parentAccountId?: string },
): Promise<boolean> {
  if (opts.playerProfileId && community.owner_player_profile_id === opts.playerProfileId) {
    const role = await loadActiveMembershipRole(db, community.id, opts.playerProfileId);
    return role === "owner";
  }
  if (opts.parentAccountId && community.coach_parent_account_id === opts.parentAccountId) {
    return true;
  }
  return false;
}
