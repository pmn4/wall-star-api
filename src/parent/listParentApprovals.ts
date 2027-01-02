import type { Pool } from "pg";

import { deriveEphemeralLeaderboardAlias } from "../games/leaderboardAlias.js";
import {
  REQUEST_TYPE_GROUP_CREATE,
  REQUEST_TYPE_GROUP_JOIN,
} from "../communities/parentGroupApproval.js";

export const ONBOARDING_CLAIM_REQUEST_TYPE = "onboarding_claim";
export const PARENT_APPROVAL_LIST_LIMIT = 100;

const PARENT_ALIAS_SCOPE_GAME_ID = "00000000-0000-0000-0000-000000000001";

export type ParentApprovalListStatus = "pending" | "approved" | "denied";

export type OnboardingClaimSummary = {
  held_set_count: number;
  /** Up to three published game titles represented in held sets. */
  game_titles: string[];
};

export type GroupCreateSummary = {
  group_name: string;
  game_count: number;
};

export type GroupJoinSummary = {
  community_name: string;
};

export type ParentApprovalSummary =
  | OnboardingClaimSummary
  | GroupCreateSummary
  | GroupJoinSummary;

export type ParentApprovalListItem = {
  approval_request_id: string;
  request_type: string;
  player_profile_id: string;
  player_alias: string;
  created_at: string;
  status: ParentApprovalListStatus;
  summary: ParentApprovalSummary;
};

function playerAliasForParentZone(playerProfileId: string): string {
  // COPPA: parent list never returns claim display_name; stable public-style alias only.
  return deriveEphemeralLeaderboardAlias(playerProfileId, PARENT_ALIAS_SCOPE_GAME_ID);
}

async function loadHeldSetSummary(
  pool: Pool,
  playerProfileId: string,
): Promise<OnboardingClaimSummary> {
  const res = await pool.query<{ title: string }>(
    `SELECT DISTINCT g.title
     FROM set_records sr
     INNER JOIN game_sessions gs ON gs.id = sr.game_session_id
     INNER JOIN games g ON g.id = gs.game_id
     WHERE gs.player_profile_id = $1::uuid
       AND sr.published_to_leaderboard = false
     ORDER BY g.title ASC
     LIMIT 3`,
    [playerProfileId],
  );
  const countRes = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
     FROM set_records sr
     INNER JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.player_profile_id = $1::uuid
       AND sr.published_to_leaderboard = false`,
    [playerProfileId],
  );
  return {
    held_set_count: countRes.rows[0]?.n ?? 0,
    game_titles: res.rows.map((r) => r.title),
  };
}

async function buildSummary(
  pool: Pool,
  requestType: string,
  playerProfileId: string,
  payload: Record<string, unknown>,
): Promise<ParentApprovalSummary> {
  if (requestType === ONBOARDING_CLAIM_REQUEST_TYPE) {
    return loadHeldSetSummary(pool, playerProfileId);
  }
  if (requestType === REQUEST_TYPE_GROUP_CREATE) {
    const name = typeof payload.name === "string" ? payload.name : "";
    const gameIds = Array.isArray(payload.game_ids) ? payload.game_ids : [];
    return { group_name: name, game_count: gameIds.length };
  }
  if (requestType === REQUEST_TYPE_GROUP_JOIN) {
    const communityId = typeof payload.community_id === "string" ? payload.community_id : "";
    if (!communityId) {
      return { community_name: "" };
    }
    const res = await pool.query<{ name: string }>(
      `SELECT name FROM communities WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1`,
      [communityId],
    );
    return { community_name: res.rows[0]?.name ?? "" };
  }
  return { held_set_count: 0, game_titles: [] };
}

export async function listParentApprovalsForHousehold(
  pool: Pool,
  householdId: string,
  status: ParentApprovalListStatus,
): Promise<ParentApprovalListItem[]> {
  const res = await pool.query<{
    id: string;
    request_type: string;
    player_profile_id: string;
    created_at: Date;
    status: ParentApprovalListStatus;
    payload: Record<string, unknown>;
  }>(
    `SELECT id::text, request_type, player_profile_id::text, created_at,
            status::text, payload
     FROM parent_approval_requests
     WHERE household_id = $1::uuid
       AND status = $2::parent_approval_status
     ORDER BY created_at DESC
     LIMIT $3`,
    [householdId, status, PARENT_APPROVAL_LIST_LIMIT],
  );

  const items: ParentApprovalListItem[] = [];
  for (const row of res.rows) {
    const summary = await buildSummary(pool, row.request_type, row.player_profile_id, row.payload);
    items.push({
      approval_request_id: row.id,
      request_type: row.request_type,
      player_profile_id: row.player_profile_id,
      player_alias: playerAliasForParentZone(row.player_profile_id),
      created_at: row.created_at.toISOString(),
      status: row.status,
      summary,
    });
  }
  return items;
}
