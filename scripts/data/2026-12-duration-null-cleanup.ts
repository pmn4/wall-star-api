/**
 * One-off data cleanup for legacy default duration_seconds=60 on omitted client duration.
 * Not a migration — run manually with explicit --apply or --revert only.
 */
import "dotenv/config";

import pg from "pg";

const BACKUP_TABLE = "set_records_duration_cleanup_backup";

/** Rows we will NULL out: explicit client omission after metadata tracking shipped. */
const CLEAN_WHERE = `
  duration_seconds = 60
  AND (metadata->>'duration_client_provided') = 'false'
`;

/** Pre-metadata rows: still 60, flag absent — report only, never touch. */
const FLAG_MISSING_WHERE = `
  duration_seconds = 60
  AND (metadata->>'duration_client_provided') IS NULL
`;

function parseMode(argv: string[]): "dry-run" | "apply" | "revert" {
  const apply = argv.includes("--apply");
  const revert = argv.includes("--revert");
  if (apply && revert) {
    throw new Error("Use only one of --apply or --revert");
  }
  if (apply) {
    return "apply";
  }
  if (revert) {
    return "revert";
  }
  return "dry-run";
}

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }
  return url;
}

async function ensureBackupTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
      set_record_id uuid PRIMARY KEY,
      old_duration_seconds integer NOT NULL,
      cleaned_at timestamptz NOT NULL
    )
  `);
}

async function dryRun(client: pg.PoolClient): Promise<void> {
  const toClean = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM set_records WHERE ${CLEAN_WHERE}`,
  );
  const flagMissing = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM set_records WHERE ${FLAG_MISSING_WHERE}`,
  );
  process.stdout.write(`rows_to_clean=${toClean.rows[0]?.count ?? "0"}\n`);
  process.stdout.write(`rows_duration_60_flag_missing=${flagMissing.rows[0]?.count ?? "0"}\n`);
}

async function applyCleanup(client: pg.PoolClient): Promise<void> {
  await ensureBackupTable(client);
  await client.query("BEGIN");
  try {
    const backed = await client.query(
      `INSERT INTO ${BACKUP_TABLE} (set_record_id, old_duration_seconds, cleaned_at)
       SELECT id, duration_seconds, now()
       FROM set_records
       WHERE ${CLEAN_WHERE}
       ON CONFLICT (set_record_id) DO UPDATE SET
         old_duration_seconds = EXCLUDED.old_duration_seconds,
         cleaned_at = EXCLUDED.cleaned_at`,
    );
    const updated = await client.query(
      `UPDATE set_records SET duration_seconds = NULL WHERE ${CLEAN_WHERE}`,
    );
    await client.query("COMMIT");
    process.stdout.write(`rows_backed_up=${String(backed.rowCount ?? 0)}\n`);
    process.stdout.write(`rows_updated=${String(updated.rowCount ?? 0)}\n`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function revertCleanup(client: pg.PoolClient): Promise<void> {
  await ensureBackupTable(client);
  const restored = await client.query(
    `UPDATE set_records AS sr
     SET duration_seconds = b.old_duration_seconds
     FROM ${BACKUP_TABLE} AS b
     WHERE sr.id = b.set_record_id
       AND sr.duration_seconds IS DISTINCT FROM b.old_duration_seconds`,
  );
  process.stdout.write(`rows_restored=${String(restored.rowCount ?? 0)}\n`);
}

async function main(): Promise<void> {
  const mode = parseMode(process.argv.slice(2));
  const pool = new pg.Pool({ connectionString: requireDatabaseUrl() });
  const client = await pool.connect();
  try {
    if (mode === "dry-run") {
      await dryRun(client);
    } else if (mode === "apply") {
      await applyCleanup(client);
    } else {
      await revertCleanup(client);
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});