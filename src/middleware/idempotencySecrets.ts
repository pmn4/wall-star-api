/** Matches device bearer tokens in serialized JSON (defense in depth for cache storage). */
const WST_TOKEN_IN_JSON = /wst_[A-Za-z0-9_-]{10,}/;

const SECRET_FIELD_NAMES = new Set([
  "device_token",
  "claim_secret",
  "invite_code",
  "code",
]);

/**
 * Returns true when a response must not be stored in the header idempotency cache.
 */
export function responsePayloadContainsSecrets(payload: unknown): boolean {
  if (payload == null || typeof payload !== "object") {
    if (typeof payload === "string" && WST_TOKEN_IN_JSON.test(payload)) {
      return true;
    }
    return false;
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (responsePayloadContainsSecrets(item)) {
        return true;
      }
    }
    return false;
  }
  const record = payload as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (SECRET_FIELD_NAMES.has(key)) {
      return true;
    }
    if (key === "invite" && value != null && typeof value === "object") {
      const invite = value as Record<string, unknown>;
      if (typeof invite.code === "string" && invite.code.length > 0) {
        return true;
      }
    }
    if (responsePayloadContainsSecrets(value)) {
      return true;
    }
  }
  const serialized = JSON.stringify(payload);
  return WST_TOKEN_IN_JSON.test(serialized);
}