/**
 * Single source of truth for parental consent methods and COPPA verification trust.
 * Only code paths that receive a successful third-party verification result may write verified methods.
 */

export const ConsentMethod = {
  unverified: "unverified",
  legacyStubUnverified: "legacy_stub_unverified",
  paymentCardVerified: "payment_card_verified",
  governmentIdVerified: "government_id_verified",
  knowledgeBasedVerified: "knowledge_based_verified",
} as const;

export type ConsentMethodValue = (typeof ConsentMethod)[keyof typeof ConsentMethod];

const COPPA_VERIFIED_METHODS = new Set<string>([
  ConsentMethod.paymentCardVerified,
  ConsentMethod.governmentIdVerified,
  ConsentMethod.knowledgeBasedVerified,
]);

/** Subset of consent_method values that may be written after successful VPC. */
export type CoppaVerifiedMethod =
  | typeof ConsentMethod.paymentCardVerified
  | typeof ConsentMethod.governmentIdVerified
  | typeof ConsentMethod.knowledgeBasedVerified;

export function isCoppaVerifiedConsent(method: string): method is CoppaVerifiedMethod {
  return COPPA_VERIFIED_METHODS.has(method);
}

/** SQL-ready list of consent_method values that count as COPPA-verified (for EXISTS subqueries). */
export function coppaVerifiedConsentMethodSqlList(): string {
  return [...COPPA_VERIFIED_METHODS].map((m) => `'${m}'`).join(", ");
}

export type CoppaVerificationProof = {
  method: CoppaVerifiedMethod;
  verifier: string;
  verifiedAt: Date;
  vendorRef: string;
};

/**
 * Future VPC integrators call this after a successful check; self-link and stubs never do.
 */
export function consentMethodForSuccessfulVerification(proof: CoppaVerificationProof): CoppaVerifiedMethod {
  if (!isCoppaVerifiedConsent(proof.method)) {
    throw new Error(`COPPA verification proof method is not verified: ${proof.method}`);
  }
  if (!proof.verifier?.trim()) {
    throw new Error("COPPA verification proof missing verifier");
  }
  if (!(proof.verifiedAt instanceof Date) || Number.isNaN(proof.verifiedAt.getTime())) {
    throw new Error("COPPA verification proof missing verifiedAt");
  }
  if (!proof.vendorRef?.trim()) {
    throw new Error("COPPA verification proof missing vendorRef");
  }
  return proof.method;
}