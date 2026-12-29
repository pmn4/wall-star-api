import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalJsonString } from "../src/middleware/canonicalJson.js";

function bodyHash(body: unknown): string {
  return createHash("sha256").update(canonicalJsonString(body)).digest("hex");
}

describe("canonicalJsonString", () => {
  it("sorts object keys recursively for stable hashing", () => {
    const a = { reaction_key: "cheer", z: 1, nested: { b: 2, a: 1 } };
    const b = { nested: { a: 1, b: 2 }, z: 1, reaction_key: "cheer" };
    expect(bodyHash(a)).toBe(bodyHash(b));
    expect(bodyHash(undefined)).toBe(bodyHash(undefined));
  });
});