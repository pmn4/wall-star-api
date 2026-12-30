/* Email-plus / text-plus parental consent requests; extend consent_method CHECK. */

exports.shorthands = undefined;

const CONSENT_METHOD_CHECK = `consent_method IN (
  'unverified',
  'legacy_stub_unverified',
  'payment_card_verified',
  'government_id_verified',
  'knowledge_based_verified',
  'email_plus',
  'text_plus'
)`;

exports.up = (pgm) => {
  pgm.dropConstraint("parent_accounts", "parent_accounts_consent_method_check");
  pgm.addConstraint("parent_accounts", "parent_accounts_consent_method_check", { check: CONSENT_METHOD_CHECK });

  pgm.createTable("parent_consent_requests", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    parent_account_id: {
      type: "uuid",
      notNull: true,
      references: "parent_accounts",
      onDelete: "cascade",
    },
    channel: { type: "text", notNull: true },
    destination: { type: "text", notNull: true },
    code_hash: { type: "text", notNull: true },
    link_token_hash: { type: "text", notNull: true },
    expires_at: { type: "timestamptz", notNull: true },
    confirmed_at: { type: "timestamptz" },
    followup_due_at: { type: "timestamptz" },
    followup_sent_at: { type: "timestamptz" },
    revoked_at: { type: "timestamptz" },
    revoke_token_hash: { type: "text" },
    adult_signal_source: { type: "text" },
    adult_signal_value: { type: "text" },
    adult_signal_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("parent_consent_requests", "parent_consent_requests_channel_check", {
    check: "channel IN ('email', 'sms')",
  });
  pgm.createIndex("parent_consent_requests", "parent_account_id");
  pgm.createIndex("parent_consent_requests", "code_hash");
  pgm.createIndex("parent_consent_requests", "link_token_hash");
  pgm.createIndex("parent_consent_requests", "revoke_token_hash");
  pgm.createIndex("parent_consent_requests", ["followup_due_at"], {
    where: "followup_sent_at IS NULL AND revoked_at IS NULL AND confirmed_at IS NOT NULL",
  });
};

exports.down = (pgm) => {
  pgm.dropTable("parent_consent_requests");

  // Rows with email/text plus must downgrade to a value the prior CHECK allows.
  pgm.sql(
    `UPDATE parent_accounts
     SET consent_method = 'unverified', consent_verified_at = NULL
     WHERE consent_method IN ('email_plus', 'text_plus')`,
  );

  const LEGACY_CONSENT_METHOD_CHECK = `consent_method IN (
  'unverified',
  'legacy_stub_unverified',
  'payment_card_verified',
  'government_id_verified',
  'knowledge_based_verified'
)`;
  pgm.dropConstraint("parent_accounts", "parent_accounts_consent_method_check");
  pgm.addConstraint("parent_accounts", "parent_accounts_consent_method_check", {
    check: LEGACY_CONSENT_METHOD_CHECK,
  });
};
