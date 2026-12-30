import { describe, expect, it } from "vitest";

import {
  ConsentMethod,
  consentMethodForSuccessfulVerification,
  consentMethodSatisfiesUnder13Gate,
  isCoppaVerifiedConsent,
  type Under13GateVerifiedMethod,
} from "../internal/privacy/parentConsent.js";

const VERIFIED_METHODS: Under13GateVerifiedMethod[] = [ConsentMethod.emailPlus, ConsentMethod.textPlus];

describe("parentConsent", () => {
  it("consentMethodForSuccessfulVerification round-trips every under-13 gate method", () => {
    const verifiedAt = new Date("2026-01-15T12:00:00.000Z");
    for (const method of VERIFIED_METHODS) {
      expect(consentMethodSatisfiesUnder13Gate(method)).toBe(true);
      expect(isCoppaVerifiedConsent(method)).toBe(true);
      const out = consentMethodForSuccessfulVerification({
        method,
        verifier: "wall-star-consent",
        verifiedAt,
        vendorRef: "consent_fixture_123",
      });
      expect(out).toBe(method);
    }
  });

  it("consentMethodForSuccessfulVerification throws for methods outside the gate", () => {
    const proof = {
      verifier: "test",
      verifiedAt: new Date(),
      vendorRef: "ref",
    };
    for (const method of [
      ConsentMethod.unverified,
      ConsentMethod.revoked,
      ConsentMethod.legacyStubUnverified,
      ConsentMethod.paymentCardVerified,
    ] as const) {
      expect(consentMethodSatisfiesUnder13Gate(method)).toBe(false);
      expect(() =>
        consentMethodForSuccessfulVerification({
          ...proof,
          method: method as unknown as Under13GateVerifiedMethod,
        }),
      ).toThrow(/does not satisfy under-13 gate/);
    }
  });
});
