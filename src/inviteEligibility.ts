/** Whether an invite row may be used for onboarding attach (mirrors invites resolve logic). */

export type InviteEligibilityRow = {
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
};

export function isInviteUnavailable(row: InviteEligibilityRow): boolean {
  if (row.expires_at && row.expires_at.getTime() < Date.now()) {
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