import { describe, expect, it } from "vitest";

import { parseLeaderboardPagination } from "../src/games/leaderboardPagination.js";

describe("parseLeaderboardPagination", () => {
  it("applies defaults", () => {
    const r = parseLeaderboardPagination({});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toEqual({ limit: 25, offset: 0 });
    }
  });

  it("rejects invalid limit and offset", () => {
    expect(parseLeaderboardPagination({ limit: "nope" }).ok).toBe(false);
    expect(parseLeaderboardPagination({ limit: 0 }).ok).toBe(false);
    expect(parseLeaderboardPagination({ limit: 500 }).ok).toBe(false);
    expect(parseLeaderboardPagination({ offset: 10_001 }).ok).toBe(false);
  });
});