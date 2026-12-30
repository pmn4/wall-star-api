/** Validate parent's own email destination (not child data). */
export function isValidParentConsentEmail(destination: string): boolean {
  const trimmed = destination.trim();
  if (trimmed.length < 3 || trimmed.length > 254) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/** E.164: leading + and 8–15 digits (parent's own phone). */
export function isValidParentConsentE164(destination: string): boolean {
  const trimmed = destination.trim();
  return /^\+[1-9]\d{7,14}$/.test(trimmed);
}

export function normalizeConsentDestination(channel: "email" | "sms", destination: string): string {
  if (channel === "email") {
    return destination.trim().toLowerCase();
  }
  return destination.trim();
}

export function validateConsentDestination(
  channel: "email" | "sms",
  destination: string,
): { ok: true; normalized: string } | { ok: false; message: string } {
  if (typeof destination !== "string" || !destination.trim()) {
    return { ok: false, message: "destination is required" };
  }
  if (channel === "email") {
    if (!isValidParentConsentEmail(destination)) {
      return { ok: false, message: "destination must be a valid email address" };
    }
    return { ok: true, normalized: normalizeConsentDestination(channel, destination) };
  }
  if (!isValidParentConsentE164(destination)) {
    return { ok: false, message: "destination must be E.164 phone (e.g. +15551234567)" };
  }
  return { ok: true, normalized: normalizeConsentDestination(channel, destination) };
}
