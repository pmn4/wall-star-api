import { afterEach, describe, expect, it } from "vitest";

import {
  isAllowUnverifiedU13Consent,
  isParentSelfLinkExchangeEnabled,
} from "../src/config/allowUnverifiedU13Consent.js";
import { restoreConsentFlags, snapshotConsentFlags } from "./consentFlagEnv.js";

describe("isAllowUnverifiedU13Consent exact env match", () => {
  let snap = snapshotConsentFlags();

  afterEach(() => {
    restoreConsentFlags(snap);
    snap = snapshotConsentFlags();
  });

  it("is off when unset, TRUE, 1, or true with trailing space", () => {
    delete process.env.ALLOW_UNVERIFIED_U13_CONSENT;
    expect(isAllowUnverifiedU13Consent()).toBe(false);
    expect(isParentSelfLinkExchangeEnabled()).toBe(false);

    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "TRUE";
    expect(isAllowUnverifiedU13Consent()).toBe(false);

    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "1";
    expect(isAllowUnverifiedU13Consent()).toBe(false);

    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "true ";
    expect(isAllowUnverifiedU13Consent()).toBe(false);
  });

  it("is on only when the raw env value is exactly true", () => {
    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "true";
    expect(isAllowUnverifiedU13Consent()).toBe(true);
    expect(isParentSelfLinkExchangeEnabled()).toBe(true);
  });
});