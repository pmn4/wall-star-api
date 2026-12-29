/** Whether an invite row may be used for onboarding attach (mirrors invites resolve logic). */

export type InviteEligibilityRow = {
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
};

/** Matches SQL: expired when expires_at IS NOT NULL AND expires_at <= now(). */
export function isInviteUnavailable(row: InviteEligibilityRow, nowMs: number = Date.now()): boolean {
  if (row.expires_at != null && row.expires_at.getTime() <= nowMs) {
    return true;
  }
  if (row.max_uses === 0) {
    return true;
  }
  if (row.max_uses != null && row.max_uses > 0 && row.use_count >= row.max_uses) {
    return true;
  }
  return false;
}