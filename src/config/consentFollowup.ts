const DEFAULT_FOLLOWUP_DELAY_MS = 24 * 60 * 60 * 1000;

/** Delay before delayed follow-up confirmation (revoke affordance). */
export function consentFollowupDelayMs(): number {
  const raw = process.env.CONSENT_FOLLOWUP_DELAY?.trim();
  if (!raw) {
    return DEFAULT_FOLLOWUP_DELAY_MS;
  }
  const asMs = Number(raw);
  if (Number.isFinite(asMs) && asMs > 0) {
    return asMs;
  }
  const asSeconds = Number.parseInt(raw, 10);
  if (Number.isFinite(asSeconds) && asSeconds > 0) {
    return asSeconds * 1000;
  }
  return DEFAULT_FOLLOWUP_DELAY_MS;
}
