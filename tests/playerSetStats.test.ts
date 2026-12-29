import { describe, expect, it } from "vitest";

import { consecutiveUtcDaysFromSorted } from "../src/sets/playerSetStats.js";

describe("consecutiveUtcDaysFromSorted", () => {
  it("returns 0 for no days", () => {
    expect(consecutiveUtcDaysFromSorted([])).toBe(0);
  });

  it("counts a contiguous run from the newest day", () => {
    expect(consecutiveUtcDaysFromSorted(["2026-03-05", "2026-03-04", "2026-03-03"])).toBe(3);
    expect(consecutiveUtcDaysFromSorted(["2026-03-05", "2026-03-03"])).toBe(1);
  });
});