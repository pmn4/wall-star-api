import { canPublishForPlayer } from "../internal/privacy/canPublishForPlayer.js";
import { getPool } from "./db.js";

export type SetUploadStatus = "posted" | "held_for_parent" | "rejected";

type PlayerApprovalRow = {
  is_under_13: boolean;
  approval_status: string | null;
};

export type OnboardingAccountState = "pending_parent_approval" | "approved";

export function accountStateFromApproval(
  isUnder13: boolean,
  latestOnboardingApprovalStatus: string | null,
): OnboardingAccountState {
  if (!isUnder13) {
    return "approved";
  }
  if (latestOnboardingApprovalStatus === "approved") {
    return "approved";
  }
  return "pending_parent_approval";
}

async function loadPlayerApproval(playerProfileId: string): Promise<PlayerApprovalRow | null> {
  const pool = getPool();
  const result = await pool.query<PlayerApprovalRow>(
    `SELECT p.is_under_13,
            (
              SELECT par.status::text
              FROM parent_approval_requests par
              WHERE par.player_profile_id = p.id
                AND par.request_type = 'onboarding_claim'
              ORDER BY par.created_at DESC
              LIMIT 1
            ) AS approval_status
     FROM player_profiles p
     WHERE p.id = $1::uuid
     LIMIT 1`,
    [playerProfileId],
  );
  return result.rows[0] ?? null;
}

/** Map DB rows to the iOS-facing set upload status. */
export async function resolveSetUploadStatus(
  playerProfileId: string,
  publishedToLeaderboard: boolean,
): Promise<SetUploadStatus> {
  if (publishedToLeaderboard) {
    return "posted";
  }
  const row = await loadPlayerApproval(playerProfileId);
  if (!row) {
    return "rejected";
  }
  if (row.approval_status === "denied") {
    return "rejected";
  }
  if (row.is_under_13) {
    return "held_for_parent";
  }
  return "posted";
}

/** Whether new set rows should be written with published_to_leaderboard true. */
export async function shouldPublishSetOnCreate(playerProfileId: string): Promise<boolean> {
  const row = await loadPlayerApproval(playerProfileId);
  if (!row) {
    return false;
  }
  if (row.approval_status === "denied") {
    return false;
  }
  const pool = getPool();
  if (!(await canPublishForPlayer(pool, playerProfileId))) {
    return false;
  }
  if (row.is_under_13) {
    return row.approval_status === "approved";
  }
  return true;
}