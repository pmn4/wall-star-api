/* Soft-leave for squad memberships: row stays for history; active rows have left_at NULL.
   Down migration drops left_at and makes every membership appear active again (unsafe rollback). */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("community_memberships", {
    left_at: { type: "timestamptz", notNull: false },
  });
  pgm.sql(`
    CREATE INDEX community_memberships_active_idx
    ON community_memberships (community_id, player_profile_id)
    WHERE left_at IS NULL
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropIndex("community_memberships", [], { name: "community_memberships_active_idx" });
  pgm.dropColumn("community_memberships", "left_at");
};