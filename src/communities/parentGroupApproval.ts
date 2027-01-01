import type { PoolClient } from "pg";

import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import {
  insertChallengeCommunity,
  type GroupCreatePayload,
} from "./createPrivateGroup.js";

export const REQUEST_TYPE_GROUP_CREATE = "group_create";
export const REQUEST_TYPE_GROUP_JOIN = "group_join";

export type ApprovalRequestRow = {
  id: string;
  household_id: string;
  player_profile_id: string;
  request_type: string;
  payload: GroupCreatePayload | GroupJoinPayload;
  status: string;
};

export type GroupJoinPayload = {
  community_id: string;
  invite_id: string;
};

export async function executeGroupCreateApproval(
  client: PoolClient,
  row: ApprovalRequestRow,
): Promise<{ communityId: string } | { error: "consent" | "invalid_payload" | "create_failed" }> {
  if (!(await canPublishForPlayer(client, row.player_profile_id))) {
    return { error: "consent" };
  }
  const payload = row.payload as GroupCreatePayload;
  if (payload?.kind !== "challenge" || !payload.name || !Array.isArray(payload.game_ids)) {
    return { error: "invalid_payload" };
  }
  const created = await insertChallengeCommunity(client, row.player_profile_id, payload);
  if ("error" in created) {
    return { error: "create_failed" };
  }
  return { communityId: created.communityId };
}

export async function executeGroupJoinApproval(
  client: PoolClient,
  row: ApprovalRequestRow,
): Promise<{ communityId: string } | { error: "consent" | "invalid_payload" }> {
  if (!(await canPublishForPlayer(client, row.player_profile_id))) {
    return { error: "consent" };
  }
  const payload = row.payload as GroupJoinPayload;
  if (!payload?.community_id) {
    return { error: "invalid_payload" };
  }
  const existing = await client.query(
    `SELECT 1 FROM community_memberships
     WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
    [payload.community_id, row.player_profile_id],
  );
  if ((existing.rowCount ?? 0) > 0) {
    return { communityId: payload.community_id };
  }
  await client.query(
    `INSERT INTO community_memberships (community_id, player_profile_id, role, left_at)
     VALUES ($1::uuid, $2::uuid, 'member', NULL)
     ON CONFLICT (community_id, player_profile_id)
     DO UPDATE SET left_at = NULL, role = 'member'`,
    [payload.community_id, row.player_profile_id],
  );
  if (payload.invite_id) {
    await client.query(`UPDATE invites SET use_count = use_count + 1 WHERE id = $1::uuid`, [payload.invite_id]);
  }
  return { communityId: payload.community_id };
}
