import { describe, expect, it } from "vitest";

import { displayNameForViewer } from "../internal/privacy/displayNameForViewer.js";

describe("displayNameForViewer", () => {
  const subject = {
    playerProfileId: "p1",
    displayName: "Alex",
    isUnder13: true,
    showDisplayNamePublicly: false,
  };

  it("shows real name to parent", () => {
    expect(
      displayNameForViewer(subject, { kind: "parent", householdId: "h1" }),
    ).toBe("Alex");
  });

  it("redacts for anonymous viewers when under 13", () => {
    expect(displayNameForViewer(subject, { kind: "anonymous" })).toBe("Player");
  });
});