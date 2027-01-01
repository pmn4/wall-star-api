import type { Pool } from "pg";

import { REQUEST_TYPE_GROUP_CREATE, REQUEST_TYPE_GROUP_JOIN } from "./parentGroupApproval.js";

export type MineCommunityRow = {
  id: string;
  kind: string;
  name: string;
  role: string;
};

export type MineApprovalRequestRow = {
  approval_request_id: string;
  kind: "group_create" | "group_join";
  community_id: string | null;
  name: string | null;
  status: "pending" | "denied";
  decided_at: string | null;
};

export async function loadMineCommunities(
  pool: Pool,
  playerProfileId: string,
): Promise<MineCommunityRow[]> {
  const res = await pool.query<MineCommunityRow>(
    `SELECT c.id::text, c.kind, c.name, cm.role
     FROM community_memberships cm
     INNER JOIN communities c ON c.id = cm.community_id
     WHERE cm.player_profile_id = $1::uuid
       AND cm.left_at IS NULL
       AND c.kind IN ('challenge', 'team')
     ORDER BY c.name ASC`,
    [playerProfileId],
  );
  return res.rows;
}

export async function loadMineGroupApprovalRequests(
  pool: Pool,
  playerProfileId: string,
): Promise<MineApprovalRequestRow[]> {
  const res = await pool.query<{
    id: string;
    request_type: string;
    payload: { name?: string; community_id?: string };
    status: string;
    resolved_at: Date | null;
  }>(
    `SELECT id::text, request_type, payload, status::text, resolved_at
     FROM parent_approval_requests
     WHERE player_profile_id = $1::uuid
       AND request_type IN ($2, $3)
       AND status IN ('pending', 'denied')
     ORDER BY created_at DESC`,
    [playerProfileId, REQUEST_TYPE_GROUP_CREATE, REQUEST_TYPE_GROUP_JOIN],
  );
  return res.rows.map((row) => {
    const kind = row.request_type === REQUEST_TYPE_GROUP_CREATE ? "group_create" : "group_join";
    let communityId: string | null = row.payload.community_id ?? null;
    let name: string | null = row.payload.name ?? null;
    if (kind === "group_create") {
      communityId = null;
      name = row.payload.name ?? null;
    }
    return {
      approval_request_id: row.id,
      kind,
      community_id: communityId,
      name,
      status: row.status as "pending" | "denied",
      decided_at: row.resolved_at ? row.resolved_at.toISOString() : null,
    };
  });
}
