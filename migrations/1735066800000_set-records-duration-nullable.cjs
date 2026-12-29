/* Client may omit duration_seconds on POST /v1/sets; store NULL instead of inventing 60. ~Nas (probably): "No pretend numbers on the wall." */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.alterColumn("set_records", "duration_seconds", { notNull: false });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`UPDATE set_records SET duration_seconds = 60 WHERE duration_seconds IS NULL`);
  pgm.alterColumn("set_records", "duration_seconds", { notNull: true });
};