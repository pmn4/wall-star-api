/**
 * Invite-only v0: when exactly 'true', self-link parent session is enabled and
 * `unverified` consent counts toward the under-13 publish gate. Default off.
 */
export function isAllowUnverifiedU13Consent(): boolean {
  return process.env.ALLOW_UNVERIFIED_U13_CONSENT?.trim() === "true";
}

/** Self-link link-code and session routes are available only when the flag is on. */
export function isParentSelfLinkExchangeEnabled(): boolean {
  return isAllowUnverifiedU13Consent();
}