/* One player/household per device_install_id; replay rotates tokens. ~Nas (probably): "Same install, same wall — rotate the key." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable("device_install_claims", {
    device_install_id: { type: "uuid", primaryKey: true },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("device_install_claims", "player_profile_id");

  // Backfill from existing credentials (earliest row wins per install id).
  pgm.sql(`
    INSERT INTO device_install_claims (device_install_id, player_profile_id, household_id)
    SELECT DISTINCT ON (device_install_id)
      device_install_id,
      player_profile_id,
      household_id
    FROM device_credentials
    WHERE device_install_id IS NOT NULL
    ORDER BY device_install_id, created_at ASC
    ON CONFLICT (device_install_id) DO NOTHING
  `);

  // Keep at most one active credential per install (replay revokes older rows).
  pgm.sql(`
    UPDATE device_credentials dc
    SET revoked_at = COALESCE(dc.revoked_at, now())
    WHERE dc.device_install_id IS NOT NULL
      AND dc.revoked_at IS NULL
      AND dc.id NOT IN (
        SELECT DISTINCT ON (device_install_id) id
        FROM device_credentials
        WHERE device_install_id IS NOT NULL AND revoked_at IS NULL
        ORDER BY device_install_id, created_at ASC
      )
  `);

  pgm.createIndex("device_credentials", "device_install_id", {
    name: "device_credentials_active_install_unique",
    unique: true,
    where: "device_install_id IS NOT NULL AND revoked_at IS NULL",
  });
};

exports.down = (pgm) => {
  pgm.dropIndex("device_credentials", "device_install_id", {
    name: "device_credentials_active_install_unique",
  });
  pgm.dropTable("device_install_claims");
};