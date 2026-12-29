import { createHash, randomBytes } from "node:crypto";

/** Crockford Base32 without I, L, O, U — 10 chars ≈ 50 bits of entropy. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const LINK_CODE_TTL_MS = 15 * 60 * 1000;

export function mintHouseholdLinkCode(): { code: string; codeHash: string } {
  const bytes = randomBytes(10);
  let code = "";
  for (let i = 0; i < 10; i += 1) {
    code += CROCKFORD[bytes[i]! % CROCKFORD.length];
  }
  return { code, codeHash: hashLinkCode(code) };
}

export function hashLinkCode(code: string): string {
  const normalized = code.trim().replace(/[-\s]/g, "").toUpperCase();
  return createHash("sha256").update(normalized).digest("hex");
}