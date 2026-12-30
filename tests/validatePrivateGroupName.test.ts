import { describe, expect, it } from "vitest";

import { validatePrivateGroupName } from "../internal/privacy/validatePrivateGroupName.js";

describe("validatePrivateGroupName", () => {
  it("accepts trimmed names within 20 characters", () => {
    const result = validatePrivateGroupName("  Jamie  ");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized).toBe("Jamie");
    }
  });

  it("rejects URLs, emails, and phone-like strings", () => {
    expect(validatePrivateGroupName("https://x.test").ok).toBe(false);
    expect(validatePrivateGroupName("call me@home.com").ok).toBe(false);
    expect(validatePrivateGroupName("555-123-4567").ok).toBe(false);
  });
});
