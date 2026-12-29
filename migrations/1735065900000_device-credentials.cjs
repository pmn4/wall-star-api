/* Device bearer credentials: store SHA-256 hash only; plaintext returned once at claim. ~Nas (probably): "Hash the key, never speak what you stored." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable("device_credentials", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    token_hash: { type: "text", notNull: true },
    device_install_id: { type: "uuid" },
    revoked_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("device_credentials", "token_hash", { unique: true });
  pgm.createIndex("device_credentials", "player_profile_id");
  pgm.createIndex("device_credentials", "household_id");
};

exports.down = (pgm) => {
  pgm.dropTable("device_credentials");
};