/** Matches device bearer tokens in serialized JSON (defense in depth for cache storage). */
const WST_TOKEN_IN_JSON = /wst_[A-Za-z0-9_-]{10,}/;
/** Matches parent session bearer tokens in serialized JSON. */
const WSP_TOKEN_IN_JSON = /wsp_[A-Za-z0-9_-]{10,}/;

/** JSON field names whose values must never be stored in the idempotency cache. */
const SECRET_FIELD_NAMES = new Set(["device_token", "claim_secret", "invite_code", "parent_token"]);

function fieldNameIsSecret(field: string): boolean {
  return SECRET_FIELD_NAMES.has(field);
}

/**
 * Returns true when a response must not be stored in the header idempotency cache.
 * Normal API error shapes with a top-level `code` string are allowed.
 */
export function responsePayloadContainsSecrets(payload: unknown): boolean {
  if (payload == null || typeof payload !== "object") {
    if (typeof payload === "string" && (WST_TOKEN_IN_JSON.test(payload) || WSP_TOKEN_IN_JSON.test(payload))) {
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
    if (fieldNameIsSecret(key)) {
      if (value === "" || value === null || value === undefined) {
        continue;
      }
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
  return WST_TOKEN_IN_JSON.test(serialized) || WSP_TOKEN_IN_JSON.test(serialized);
}

/**
 * Wider secret purge than migration 1735067100000 (nested claim_secret/device_token, invite_code).
 * Shared with integration tests; production purge already ran via that migration.
 */
export const IDEMPOTENCY_SECRET_CACHE_PURGE_SQL = `
  DELETE FROM idempotency_keys
  WHERE response_body @? '$.**.claim_secret ? (@ != null)'
     OR response_body @? '$.**.device_token ? (@ != null)'
     OR response_body->>'invite_code' IS NOT NULL
     OR response_body #>> '{invite,code}' IS NOT NULL
     OR (response_body::text ~ 'wst_[A-Za-z0-9_-]{10,}')
     OR (response_body::text ~ 'wsp_[A-Za-z0-9_-]{10,}')
     OR response_body @? '$.**.parent_token ? (@ != null)';
`.trim();