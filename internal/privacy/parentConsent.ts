/**
 * Single source of truth for parental consent methods and under-13 publish gate trust.
 * Only verified consent paths may write email_plus / text_plus on parent_accounts.
 */

export const ConsentMethod = {
  unverified: "unverified",
  legacyStubUnverified: "legacy_stub_unverified",
  paymentCardVerified: "payment_card_verified",
  governmentIdVerified: "government_id_verified",
  knowledgeBasedVerified: "knowledge_based_verified",
  emailPlus: "email_plus",
  textPlus: "text_plus",
  /** Parent withdrew VPC via follow-up revoke; never satisfies the under-13 gate. */
  revoked: "revoked",
} as const;

export type ConsentMethodValue = (typeof ConsentMethod)[keyof typeof ConsentMethod];

/** Methods that satisfy the under-13 household publish gate when consent_verified_at is set. */
const UNDER13_GATE_VERIFIED_METHODS = new Set<string>([
  ConsentMethod.emailPlus,
  ConsentMethod.textPlus,
]);

export type Under13GateVerifiedMethod =
  | typeof ConsentMethod.emailPlus
  | typeof ConsentMethod.textPlus;

export function consentMethodSatisfiesUnder13Gate(method: string): method is Under13GateVerifiedMethod {
  return UNDER13_GATE_VERIFIED_METHODS.has(method);
}

/** @deprecated Use consentMethodSatisfiesUnder13Gate — name retained for gradual caller migration. */
export function isCoppaVerifiedConsent(method: string): method is Under13GateVerifiedMethod {
  return consentMethodSatisfiesUnder13Gate(method);
}

/** SQL-ready list of gate-verified consent_method values (for EXISTS subqueries). */
export function under13GateVerifiedConsentMethodSqlList(): string {
  return [...UNDER13_GATE_VERIFIED_METHODS].map((m) => `'${m}'`).join(", ");
}

/** @deprecated Use under13GateVerifiedConsentMethodSqlList */
export function coppaVerifiedConsentMethodSqlList(): string {
  return under13GateVerifiedConsentMethodSqlList();
}

export type EmailTextPlusVerificationProof = {
  method: Under13GateVerifiedMethod;
  verifier: string;
  verifiedAt: Date;
  vendorRef: string;
};

/**
 * Future integrators call this after a successful email-plus / text-plus check.
 * Self-link and stubs never do.
 */
export function consentMethodForSuccessfulVerification(
  proof: EmailTextPlusVerificationProof,
): Under13GateVerifiedMethod {
  if (!consentMethodSatisfiesUnder13Gate(proof.method)) {
    throw new Error(`Consent proof method does not satisfy under-13 gate: ${proof.method}`);
  }
  if (!proof.verifier?.trim()) {
    throw new Error("Consent verification proof missing verifier");
  }
  if (!(proof.verifiedAt instanceof Date) || Number.isNaN(proof.verifiedAt.getTime())) {
    throw new Error("Consent verification proof missing verifiedAt");
  }
  if (!proof.vendorRef?.trim()) {
    throw new Error("Consent verification proof missing vendorRef");
  }
  return proof.method;
}
