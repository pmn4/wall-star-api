import { expect } from "vitest";

/** COPPA-safe public payloads must not expose claim names or profile/household ids. */
export function expectNoPrivateIdentityFields(payload: unknown, forbiddenClaimName?: string): void {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/"display_name"/);
  expect(text).not.toMatch(/"player_profile_id"/);
  expect(text).not.toMatch(/"household_id"/);
  if (forbiddenClaimName) {
    expect(text).not.toContain(forbiddenClaimName);
  }
}