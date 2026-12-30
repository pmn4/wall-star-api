/* Distinct revoked consent state, confirm attempt counter, safe CHECK extension. */

exports.shorthands = undefined;

const CONSENT_METHOD_CHECK = `consent_method IN (
  'unverified',
  'legacy_stub_unverified',
  'payment_card_verified',
  'government_id_verified',
  'knowledge_based_verified',
  'email_plus',
  'text_plus',
  'revoked'
)`;

exports.up = (pgm) => {
  pgm.addColumn("parent_accounts", {
    consent_revoked_at: { type: "timestamptz" },
  });

  pgm.dropConstraint("parent_accounts", "parent_accounts_consent_method_check");
  pgm.addConstraint("parent_accounts", "parent_accounts_consent_method_check", {
    check: CONSENT_METHOD_CHECK,
  });

  pgm.addColumn("parent_consent_requests", {
    confirm_failed_attempts: { type: "integer", notNull: true, default: 0 },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn("parent_consent_requests", "confirm_failed_attempts");

  const LEGACY_CONSENT_METHOD_CHECK = `consent_method IN (
  'unverified',
  'legacy_stub_unverified',
  'payment_card_verified',
  'government_id_verified',
  'knowledge_based_verified',
  'email_plus',
  'text_plus'
)`;

  // Never map revoked to unverified (publishable when ALLOW_UNVERIFIED_U13_CONSENT is on).
  pgm.sql(
    `UPDATE parent_accounts
     SET consent_method = 'legacy_stub_unverified', consent_verified_at = NULL, consent_revoked_at = NULL
     WHERE consent_method = 'revoked'`,
  );
  pgm.dropColumn("parent_accounts", "consent_revoked_at");

  pgm.dropConstraint("parent_accounts", "parent_accounts_consent_method_check");
  pgm.addConstraint("parent_accounts", "parent_accounts_consent_method_check", {
    check: LEGACY_CONSENT_METHOD_CHECK,
  });
};
