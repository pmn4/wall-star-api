/**
 * Scope header idempotency cache rows to authenticated principals, request bodies, and TTL.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("idempotency_keys", {
    principal_id: { type: "text" },
    idempotency_key: { type: "text" },
    body_hash: { type: "text" },
    expires_at: { type: "timestamptz" },
  });

  pgm.sql(`
    UPDATE idempotency_keys
    SET idempotency_key = key
    WHERE idempotency_key IS NULL;
  `);

  // Legacy global cache rows cannot be replayed safely after auth scoping; discard them.
  pgm.sql(`DELETE FROM idempotency_keys WHERE principal_id IS NULL`);

  pgm.alterColumn("idempotency_keys", "principal_id", { notNull: true });
  pgm.alterColumn("idempotency_keys", "idempotency_key", { notNull: true });
  pgm.alterColumn("idempotency_keys", "body_hash", { notNull: true, default: "" });
  pgm.alterColumn("idempotency_keys", "body_hash", { default: null });

  pgm.dropConstraint("idempotency_keys", "idempotency_keys_pkey");
  pgm.dropColumns("idempotency_keys", ["key"]);
  pgm.addConstraint("idempotency_keys", "idempotency_keys_pkey", {
    primaryKey: ["principal_id", "route", "idempotency_key"],
  });
  pgm.createIndex("idempotency_keys", ["expires_at"]);
};

/**
 * Best-effort down only. Scoped rows cannot map to the legacy single-column primary key when
 * different principals reused the same Idempotency-Key, and legacy rows removed in up are gone.
 */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropIndex("idempotency_keys", ["expires_at"]);
  pgm.dropConstraint("idempotency_keys", "idempotency_keys_pkey");
  pgm.sql(`DELETE FROM idempotency_keys`);
  pgm.addColumns("idempotency_keys", {
    key: { type: "text" },
  });
  pgm.sql(`UPDATE idempotency_keys SET key = idempotency_key`);
  pgm.alterColumn("idempotency_keys", "key", { notNull: true });
  pgm.addConstraint("idempotency_keys", "idempotency_keys_pkey", { primaryKey: "key" });
  pgm.dropColumns("idempotency_keys", ["principal_id", "idempotency_key", "body_hash", "expires_at"]);
};