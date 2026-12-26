import { createHmac, timingSafeEqual } from "node:crypto";

import { config, getAdminSessionSecret } from "../config.js";

const COOKIE_SEP = ".";

type SessionPayload = {
  sub: "admin";
  iat: number;
  exp: number;
};

function b64urlEncode(data: string): string {
  return Buffer.from(data, "utf8").toString("base64url");
}

function b64urlDecode(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

function sign(unsigned: string): string {
  return createHmac("sha256", getAdminSessionSecret()).update(unsigned).digest("base64url");
}

export function createAdminSessionToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: "admin",
    iat: now,
    exp: now + config.admin.sessionTtlSeconds,
  };
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}${COOKIE_SEP}${sign(body)}`;
}

export function verifyAdminSessionToken(token: string | undefined): boolean {
  if (!token) {
    return false;
  }
  const parts = token.split(COOKIE_SEP);
  if (parts.length !== 2) {
    return false;
  }
  const [body, sig] = parts;
  const expected = sign(body);
  try {
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return false;
    }
  } catch {
    return false;
  }
  let payload: SessionPayload;
  try {
    payload = JSON.parse(b64urlDecode(body)) as SessionPayload;
  } catch {
    return false;
  }
  if (payload.sub !== "admin") {
    return false;
  }
  const now = Math.floor(Date.now() / 1000);
  return payload.exp > now;
}

export function adminCookieOptions(): {
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax";
  maxAge: number;
} {
  return {
    path: "/admin",
    httpOnly: true,
    secure: config.nodeEnv === "production",
    sameSite: "lax",
    maxAge: config.admin.sessionTtlSeconds,
  };
}