import { createHash, randomBytes } from "node:crypto";

/** Short numeric code shown to parent (hashed at rest). */
export function mintConsentCode(): { code: string; codeHash: string } {
  const n = randomBytes(4).readUInt32BE(0) % 1_000_000;
  const code = n.toString().padStart(6, "0");
  return { code, codeHash: hashConsentCode(code) };
}

export function hashConsentCode(code: string): string {
  const normalized = code.trim().replace(/\s/g, "");
  return createHash("sha256").update(`consent-code:${normalized}`).digest("hex");
}

export function mintConsentLinkToken(): { linkToken: string; linkTokenHash: string } {
  const linkToken = randomBytes(24).toString("base64url");
  return { linkToken, linkTokenHash: hashConsentLinkToken(linkToken) };
}

export function hashConsentLinkToken(linkToken: string): string {
  return createHash("sha256").update(`consent-link:${linkToken.trim()}`).digest("hex");
}

export function mintConsentRevokeToken(): { revokeToken: string; revokeTokenHash: string } {
  const revokeToken = randomBytes(24).toString("base64url");
  return { revokeToken, revokeTokenHash: hashConsentRevokeToken(revokeToken) };
}

export function hashConsentRevokeToken(revokeToken: string): string {
  return createHash("sha256").update(`consent-revoke:${revokeToken.trim()}`).digest("hex");
}

export const CONSENT_CODE_TTL_MS = 30 * 60 * 1000;
