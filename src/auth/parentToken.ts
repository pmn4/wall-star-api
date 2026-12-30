import { createHash, randomBytes } from "node:crypto";

/** Mint a parent bearer token and its stored SHA-256 hex digest. */
export function mintParentToken(): { token: string; tokenHash: string } {
  const token = `wsp_${randomBytes(32).toString("base64url")}`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { token, tokenHash };
}