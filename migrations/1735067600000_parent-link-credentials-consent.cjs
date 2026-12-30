/* Household link codes, parent bearer credentials, consent + age_source columns. ~Nas (probably): "Hash the code, gate the road." */

exports.shorthands = undefined;

const CONSENT_METHOD_CHECK = `consent_method IN (
  'unverified',
  'legacy_stub_unverified',
  'payment_card_verified',
  'government_id_verified',
  'knowledge_based_verified'
)`;

const AGE_SOURCE_CHECK = `age_source IN ('self_declared', 'apple_declared', 'apple_confirmed')`;

exports.up = (pgm) => {
  pgm.createTable("household_link_codes", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    code_hash: { type: "text", notNull: true },
    created_by_player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    expires_at: { type: "timestamptz", notNull: true },
    used_at: { type: "timestamptz" },
    revoked_at: { type: "timestamptz" },
  });
  pgm.createIndex("household_link_codes", "code_hash", { unique: true });
  pgm.createIndex("household_link_codes", "household_id");

  pgm.createTable("parent_credentials", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    parent_account_id: {
      type: "uuid",
      notNull: true,
      references: "parent_accounts",
      onDelete: "cascade",
    },
    token_hash: { type: "text", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    last_used_at: { type: "timestamptz" },
    revoked_at: { type: "timestamptz" },
  });
  pgm.createIndex("parent_credentials", "token_hash", { unique: true });
  pgm.createIndex("parent_credentials", "parent_account_id");

  pgm.addColumn("parent_accounts", {
    consent_method: { type: "text" },
    consent_verified_at: { type: "timestamptz" },
  });
  pgm.sql(`UPDATE parent_accounts SET consent_method = 'legacy_stub_unverified' WHERE consent_method IS NULL`);
  pgm.alterColumn("parent_accounts", "consent_method", { notNull: true });
  pgm.addConstraint("parent_accounts", "parent_accounts_consent_method_check", { check: CONSENT_METHOD_CHECK });
  pgm.createIndex("parent_accounts", "consent_method");

  pgm.addColumn("player_profiles", {
    age_source: { type: "text", notNull: true, default: "self_declared" },
  });
  pgm.addConstraint("player_profiles", "player_profiles_age_source_check", { check: AGE_SOURCE_CHECK });
};

exports.down = (pgm) => {
  pgm.dropConstraint("player_profiles", "player_profiles_age_source_check");
  pgm.dropColumn("player_profiles", "age_source");

  pgm.dropIndex("parent_accounts", "consent_method");
  pgm.dropConstraint("parent_accounts", "parent_accounts_consent_method_check");
  pgm.dropColumn("parent_accounts", "consent_verified_at");
  pgm.dropColumn("parent_accounts", "consent_method");

  pgm.dropTable("parent_credentials");
  pgm.dropTable("household_link_codes");
};