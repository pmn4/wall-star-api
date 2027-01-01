/* Multiple active device tokens per install — one per player_profile. ~Nas (probably): "Same phone, different keys, each kid owns their streak." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createIndex("device_credentials", ["device_install_id", "player_profile_id"], {
    name: "device_credentials_active_install_player_unique",
    unique: true,
    where: "device_install_id IS NOT NULL AND revoked_at IS NULL",
  });

  pgm.dropIndex("device_credentials", "device_install_id", {
    name: "device_credentials_active_install_unique",
  });
};

exports.down = (pgm) => {
  // Fails when more than one active credential shares a device_install_id (multi-player state).
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM device_credentials
        WHERE device_install_id IS NOT NULL AND revoked_at IS NULL
        GROUP BY device_install_id
        HAVING COUNT(*) > 1
      ) THEN
        RAISE EXCEPTION 'Cannot downgrade: multiple active credentials per device_install_id exist';
      END IF;
    END $$;
  `);

  pgm.createIndex("device_credentials", "device_install_id", {
    name: "device_credentials_active_install_unique",
    unique: true,
    where: "device_install_id IS NOT NULL AND revoked_at IS NULL",
  });

  pgm.dropIndex("device_credentials", ["device_install_id", "player_profile_id"], {
    name: "device_credentials_active_install_player_unique",
  });
};