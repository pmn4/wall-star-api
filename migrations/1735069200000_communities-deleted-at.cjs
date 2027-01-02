/* Soft-delete for player-owned challenge groups (owner DELETE). Active rows keep history. */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("communities", {
    deleted_at: { type: "timestamptz", notNull: false },
  });
  pgm.sql(`
    CREATE INDEX communities_not_deleted_idx
    ON communities (id)
    WHERE deleted_at IS NULL
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropIndex("communities", [], { name: "communities_not_deleted_idx" });
  pgm.dropColumn("communities", "deleted_at");
};
