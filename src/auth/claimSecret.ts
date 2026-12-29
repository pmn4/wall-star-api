import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Client-held secret: generate from >=128 bits CSPRNG (e.g. `randomBytes(32).toString("base64url")`).
 * Stored server-side as SHA-256 hex only. ~Nas (probably): "128 bits deep, secrets don't sleep."
 */
/** Allowed length after encoding (chars). */
export const CLAIM_SECRET_MIN_LENGTH = 32;
export const CLAIM_SECRET_MAX_LENGTH = 256;

export function hashClaimSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Returns the secret, or throws a sentinel for invalid type/length (caller maps to 400). */
export function parseClaimSecret(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError("claim_secret_type");
  }
  if (value.length < CLAIM_SECRET_MIN_LENGTH || value.length > CLAIM_SECRET_MAX_LENGTH) {
    throw new RangeError("claim_secret_length");
  }
  return value;
}

export function claimSecretsMatch(provided: string, storedHash: string | null): boolean {
  if (!storedHash) {
    return false;
  }
  const digest = hashClaimSecret(provided);
  const a = Buffer.from(digest, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}