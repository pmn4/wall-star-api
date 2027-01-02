import type { PoolClient } from "pg";

import { canPublishForPlayer } from "../../internal/privacy/canPublishForPlayer.js";
import { isInviteUnavailable } from "../inviteEligibility.js";
import {
  lockActiveCommunityForShare,
  loadCommunityAccessRow,
  loadActiveMembershipRole,
} from "../communities/communityAccess.js";
import { REQUEST_TYPE_GROUP_JOIN, type GroupJoinPayload } from "../communities/parentGroupApproval.js";

export type InviteRedeemRow = {
  id: string;
  code: string;
  purpose: string;
  community_id: string | null;
  household_id: string;
  created_by_player_profile_id: string | null;
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
};

export async function loadInviteForRedeem(
  client: PoolClient,
  code: string,
): Promise<InviteRedeemRow | null> {
  const peek = await client.query<InviteRedeemRow>(
    `SELECT i.id::text, i.code, i.purpose, i.community_id::text, i.household_id::text,
            i.created_by_player_profile_id::text,
            i.expires_at, i.max_uses, i.use_count
     FROM invites i
     WHERE UPPER(i.code) = UPPER($1)`,
    [code],
  );
  const peekRow = peek.rows[0];
  if (!peekRow) {
    return null;
  }
  if (peekRow.community_id) {
    if (!(await lockActiveCommunityForShare(client, peekRow.community_id))) {
      return null;
    }
  }

  const res = await client.query<InviteRedeemRow>(
    `SELECT i.id::text, i.code, i.purpose, i.community_id::text, i.household_id::text,
            i.created_by_player_profile_id::text,
            i.expires_at, i.max_uses, i.use_count
     FROM invites i
     WHERE UPPER(i.code) = UPPER($1)
     FOR UPDATE`,
    [code],
  );
  return res.rows[0] ?? null;
}

/** Whether the invite creator may still issue community invites for this group. */
export async function inviterStillEligible(
  client: PoolClient,
  invite: InviteRedeemRow,
  communityId: string,
): Promise<boolean> {
  const community = await loadCommunityAccessRow(client, communityId);
  if (!community) {
    return false;
  }
  if (invite.created_by_player_profile_id) {
  const role = await loadActiveMembershipRole(client, communityId, invite.created_by_player_profile_id);
    return role !== null;
  }
  if (community.coach_parent_account_id) {
    const coach = await client.query(
      `SELECT 1 FROM parent_accounts
       WHERE id = $1::uuid AND household_id = $2::uuid
       LIMIT 1`,
      [community.coach_parent_account_id, invite.household_id],
    );
    return (coach.rowCount ?? 0) > 0;
  }
  return false;
}

export type RedeemCommunityInviteResult =
  | { status: "member"; communityId: string }
  | { status: "pending_parent_approval"; approvalRequestId: string; communityId: string }
  | { status: "already_member"; communityId: string }
  | { error: "not_found" | "expired" | "wrong_purpose" | "consent_required" };

export async function redeemCommunityInvite(
  client: PoolClient,
  invite: InviteRedeemRow,
  playerProfileId: string,
  householdId: string,
  isUnder13: boolean,
): Promise<RedeemCommunityInviteResult> {
  if (invite.purpose !== "community") {
    return { error: "wrong_purpose" };
  }
  if (!invite.community_id) {
    return { error: "expired" };
  }
  const community = await loadCommunityAccessRow(client, invite.community_id);
  if (!community) {
    return { error: "not_found" };
  }
  if (isInviteUnavailable(invite)) {
    return { error: "expired" };
  }
  if (!(await inviterStillEligible(client, invite, invite.community_id))) {
    return { error: "expired" };
  }

  const active = await client.query(
    `SELECT 1 FROM community_memberships
     WHERE community_id = $1::uuid AND player_profile_id = $2::uuid AND left_at IS NULL`,
    [invite.community_id, playerProfileId],
  );
  if ((active.rowCount ?? 0) > 0) {
    return { status: "already_member", communityId: invite.community_id };
  }

  if (isUnder13) {
    const existingPending = await client.query<{ id: string }>(
      `SELECT id::text FROM parent_approval_requests
       WHERE player_profile_id = $1::uuid
         AND request_type = $2
         AND status = 'pending'
         AND payload->>'community_id' = $3
       ORDER BY created_at DESC
       LIMIT 1`,
      [playerProfileId, REQUEST_TYPE_GROUP_JOIN, invite.community_id],
    );
    if (existingPending.rows[0]?.id) {
      const approvalRequestId = existingPending.rows[0].id;
      const refreshedPayload: GroupJoinPayload = {
        community_id: invite.community_id,
        invite_id: invite.id,
      };
      await client.query(
        `UPDATE parent_approval_requests
         SET payload = $2::jsonb
         WHERE id = $1::uuid
           AND status = 'pending'`,
        [approvalRequestId, JSON.stringify(refreshedPayload)],
      );
      return {
        status: "pending_parent_approval",
        approvalRequestId,
        communityId: invite.community_id,
      };
    }
    const payload: GroupJoinPayload = { community_id: invite.community_id, invite_id: invite.id };
    const pending = await client.query<{ id: string }>(
      `INSERT INTO parent_approval_requests (
         household_id, player_profile_id, request_type, payload, status
       ) VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, 'pending')
       RETURNING id::text`,
      [householdId, playerProfileId, REQUEST_TYPE_GROUP_JOIN, JSON.stringify(payload)],
    );
    const approvalRequestId = pending.rows[0]?.id;
    if (!approvalRequestId) {
      throw new Error("approval insert failed");
    }
    return {
      status: "pending_parent_approval",
      approvalRequestId,
      communityId: invite.community_id,
    };
  }

  if (!(await canPublishForPlayer(client, playerProfileId))) {
    return { error: "consent_required" };
  }

  await client.query(
    `INSERT INTO community_memberships (community_id, player_profile_id, role, left_at)
     VALUES ($1::uuid, $2::uuid, 'member', NULL)
     ON CONFLICT (community_id, player_profile_id)
     DO UPDATE SET left_at = NULL, role = 'member'`,
    [invite.community_id, playerProfileId],
  );
  await client.query(`UPDATE invites SET use_count = use_count + 1 WHERE id = $1::uuid`, [invite.id]);
  return { status: "member", communityId: invite.community_id };
}
