import { describe, expect, it } from "vitest";

import { canonicalJson } from "../src/middleware/canonicalJson.js";

describe("canonicalJson", () => {
  it("sorts object keys at every depth", () => {
    const a = { z: 1, a: { y: 2, x: 3 } };
    const b = { a: { x: 3, y: 2 }, z: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });
});