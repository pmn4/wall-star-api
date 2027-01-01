import { expect } from "vitest";

export type PrivateIdentityFieldOptions = {
  /** Household profile picker: ids are allowed; still forbid display_name and under-13 signals. */
  householdPicker?: boolean;
};

/** COPPA-safe public payloads must not expose claim names or profile/household ids. */
export function expectNoPrivateIdentityFields(
  payload: unknown,
  forbiddenClaimName?: string,
  options?: PrivateIdentityFieldOptions,
): void {
  const text = JSON.stringify(payload);
  expect(text).not.toMatch(/"display_name"/);
  expect(text).not.toMatch(/"is_under_13"/);
  if (!options?.householdPicker) {
    expect(text).not.toMatch(/"player_profile_id"/);
    expect(text).not.toMatch(/"household_id"/);
    expect(text).not.toMatch(/"device_token"/);
  }
  expect(text).not.toMatch(/"claim_secret"/);
  expect(text).not.toMatch(/"invite_code"/);
  if (!options?.householdPicker) {
    expect(text).not.toMatch(/wst_[A-Za-z0-9_-]{10,}/);
  }
  if (forbiddenClaimName) {
    expect(text).not.toContain(forbiddenClaimName);
  }
}