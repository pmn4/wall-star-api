import type { Pool, PoolClient } from "pg";

import { validatePrivateGroupName } from "../../internal/privacy/validatePrivateGroupName.js";
import {
  loadActiveMembershipRole,
  loadCommunityAccessRow,
  viewerMaySeeCommunity,
} from "./communityAccess.js";
import { REQUEST_TYPE_GROUP_JOIN } from "./parentGroupApproval.js";

type Db = Pool | PoolClient;

export type OwnerMutationDecision = "ok" | "not_found" | "forbidden";

/**
 * Challenge-group owner mutations (rename/delete): hide deleted or invisible groups,
 * forbid seeded/team rows, and distinguish members from strangers.
 */
export async function decideOwnerCommunityMutation(
  db: Db,
  communityId: string,
  viewerPlayerProfileId: string,
): Promise<OwnerMutationDecision> {
  const community = await loadCommunityAccessRow(db, communityId);
  if (!community) {
    return "not_found";
  }
  if (!(await viewerMaySeeCommunity(db, community, viewerPlayerProfileId))) {
    return "not_found";
  }
  if (community.kind !== "challenge" || !community.owner_player_profile_id) {
    return "forbidden";
  }
  const role = await loadActiveMembershipRole(db, communityId, viewerPlayerProfileId);
  if (
    community.owner_player_profile_id === viewerPlayerProfileId &&
    role === "owner"
  ) {
    return "ok";
  }
  if (role !== null) {
    return "forbidden";
  }
  return "not_found";
}

export function parseCommunityRenameBody(
  raw: unknown,
): { ok: true; normalizedName: string } | { ok: false; message: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const name = (raw as { name?: unknown }).name;
  if (typeof name !== "string") {
    return { ok: false, message: "name is required" };
  }
  const nameCheck = validatePrivateGroupName(name);
  if (!nameCheck.ok) {
    return { ok: false, message: nameCheck.message };
  }
  return { ok: true, normalizedName: nameCheck.normalized };
}

/** Soft-delete a challenge group and end memberships, invites, and pending join approvals. */
export async function softDeleteChallengeCommunity(
  client: PoolClient,
  communityId: string,
): Promise<boolean> {
  const locked = await client.query<{ id: string }>(
    `SELECT id::text FROM communities
     WHERE id = $1::uuid AND deleted_at IS NULL
     FOR UPDATE`,
    [communityId],
  );
  if (!locked.rows[0]) {
    return false;
  }

  await client.query(
    `UPDATE communities SET deleted_at = now() WHERE id = $1::uuid`,
    [communityId],
  );

  await client.query(
    `UPDATE community_memberships
     SET left_at = now()
     WHERE community_id = $1::uuid AND left_at IS NULL`,
    [communityId],
  );

  await client.query(
    `UPDATE invites
     SET expires_at = LEAST(COALESCE(expires_at, now()), now())
     WHERE community_id = $1::uuid`,
    [communityId],
  );

  await client.query(
    `UPDATE parent_approval_requests
     SET status = 'denied', resolved_at = now()
     WHERE request_type = $2
       AND status = 'pending'
       AND payload->>'community_id' = $1`,
    [communityId, REQUEST_TYPE_GROUP_JOIN],
  );

  return true;
}