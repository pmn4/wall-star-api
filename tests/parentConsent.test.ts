import { describe, expect, it } from "vitest";

import {
  ConsentMethod,
  consentMethodForSuccessfulVerification,
  isCoppaVerifiedConsent,
  type CoppaVerifiedMethod,
} from "../internal/privacy/parentConsent.js";

const VERIFIED_METHODS: CoppaVerifiedMethod[] = [
  ConsentMethod.paymentCardVerified,
  ConsentMethod.governmentIdVerified,
  ConsentMethod.knowledgeBasedVerified,
];

describe("parentConsent", () => {
  it("consentMethodForSuccessfulVerification round-trips every COPPA-verified method", () => {
    const verifiedAt = new Date("2026-01-15T12:00:00.000Z");
    for (const method of VERIFIED_METHODS) {
      expect(isCoppaVerifiedConsent(method)).toBe(true);
      const out = consentMethodForSuccessfulVerification({
        method,
        verifier: "privo",
        verifiedAt,
        vendorRef: "vpc_fixture_123",
      });
      expect(out).toBe(method);
    }
  });

  it("consentMethodForSuccessfulVerification throws for unverified consent methods", () => {
    const proof = {
      verifier: "test",
      verifiedAt: new Date(),
      vendorRef: "ref",
    };
    for (const method of [ConsentMethod.unverified, ConsentMethod.legacyStubUnverified] as const) {
      expect(isCoppaVerifiedConsent(method)).toBe(false);
      expect(() =>
        consentMethodForSuccessfulVerification({
          ...proof,
          method: method as unknown as CoppaVerifiedMethod,
        }),
      ).toThrow(/not verified/);
    }
  });
});