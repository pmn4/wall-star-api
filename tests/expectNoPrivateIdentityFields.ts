import { expect } from "vitest";

/** COPPA-safe public payloads must not expose claim names or profile/household ids. */
export function expectNoPrivateIdentityFields(payload: unknown, forbiddenClaimName?: string): void {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/"display_name"/);
  expect(text).not.toMatch(/"player_profile_id"/);
  expect(text).not.toMatch(/"household_id"/);
  expect(text).not.toMatch(/"device_token"/);
  expect(text).not.toMatch(/"claim_secret"/);
  expect(text).not.toMatch(/"invite_code"/);
  expect(text).not.toMatch(/wst_[A-Za-z0-9_-]{10,}/);
  if (forbiddenClaimName) {
    expect(text).not.toContain(forbiddenClaimName);
  }
}