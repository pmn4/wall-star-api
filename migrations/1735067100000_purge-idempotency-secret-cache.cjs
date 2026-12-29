/**
 * Drop cached HTTP idempotency replay rows whose stored JSON still contains secrets.
 * These rows are disposable cache entries only — not user-owned profile or household data.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    DELETE FROM idempotency_keys
    WHERE response_body->>'device_token' IS NOT NULL
       OR response_body->>'claim_secret' IS NOT NULL
       OR response_body->>'invite_code' IS NOT NULL
       OR response_body #>> '{invite,code}' IS NOT NULL
       OR jsonb_path_exists(response_body, '$.**.device_token')
       OR jsonb_path_exists(response_body, '$.**.claim_secret')
       OR jsonb_path_exists(response_body, '$.**.invite_code')
       OR (response_body::text ~ 'wst_[A-Za-z0-9_-]{10,}');
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = () => {
  // Purge is intentional and not reversible from SQL.
};