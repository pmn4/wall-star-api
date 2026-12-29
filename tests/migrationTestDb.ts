import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function databaseUrlParts(url: string): { adminUrl: string; dbName: string } {
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, "");
  parsed.pathname = "/postgres";
  return { adminUrl: parsed.toString(), dbName };
}

export function runMigrations(databaseUrl: string, args: string): void {
  execSync(`npx node-pg-migrate ${args}`, {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_MIGRATE: databaseUrl,
    },
    stdio: "pipe",
  });
}

/**
 * Creates an isolated database, runs fn, then drops it (requires superuser-style CREATEDB).
 */
export async function withIsolatedDatabase(
  baseDatabaseUrl: string,
  fn: (databaseUrl: string) => Promise<void>,
): Promise<void> {
  const { adminUrl, dbName: _ignored } = databaseUrlParts(baseDatabaseUrl);
  const isolatedName = `wallstar_mig_${randomUUID().replace(/-/g, "")}`;
  const isolatedUrl = new URL(baseDatabaseUrl);
  isolatedUrl.pathname = `/${isolatedName}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${isolatedName}"`);
  await admin.end();

  try {
    await fn(isolatedUrl.toString());
  } finally {
    const drop = new pg.Client({ connectionString: adminUrl });
    await drop.connect();
    await drop.query(`DROP DATABASE IF EXISTS "${isolatedName}" WITH (FORCE)`);
    await drop.end();
  }
}