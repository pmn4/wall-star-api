import { afterEach, describe, expect, it, vi } from "vitest";

import { isInviteUnavailable } from "../src/inviteEligibility.js";

describe("isInviteUnavailable", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("treats expires_at equal to now as expired", () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(
      isInviteUnavailable(
        {
          expires_at: new Date(now.getTime()),
          max_uses: 10,
          use_count: 0,
        },
        now.getTime(),
      ),
    ).toBe(true);
  });

  it("treats expires_at one ms after now as still valid", () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    expect(
      isInviteUnavailable(
        {
          expires_at: new Date(now.getTime() + 1),
          max_uses: 10,
          use_count: 0,
        },
        now.getTime(),
      ),
    ).toBe(false);
  });
});