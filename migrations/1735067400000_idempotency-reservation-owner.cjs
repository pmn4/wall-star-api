/**
 * Per-request ownership token for insert-first idempotency reservations.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("idempotency_keys", {
    owner_token: { type: "text" },
    reserved_at: { type: "timestamptz" },
  });

  pgm.sql(`
    UPDATE idempotency_keys
    SET owner_token = md5(random()::text || clock_timestamp()::text),
        reserved_at = COALESCE(created_at, now())
    WHERE owner_token IS NULL;
  `);

  pgm.alterColumn("idempotency_keys", "owner_token", { notNull: true });
  pgm.alterColumn("idempotency_keys", "reserved_at", { notNull: true });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("idempotency_keys", ["owner_token", "reserved_at"]);
};