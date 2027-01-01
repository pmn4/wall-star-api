import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const branchMigrationsDir = path.join(repoRoot, "migrations");

/** CREATE/DROP DATABASE contend under parallel vitest; run isolated migration tests one at a time. */
let isolatedDatabaseGate: Promise<void> = Promise.resolve();

async function withIsolatedDatabaseGate<T>(fn: () => Promise<T>): Promise<T> {
  const prior = isolatedDatabaseGate;
  let release!: () => void;
  isolatedDatabaseGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prior;
  try {
    return await fn();
  } finally {
    release();
  }
}

function databaseUrlParts(url: string): { adminUrl: string } {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return { adminUrl: parsed.toString() };
}

/**
 * Roll back every applied migration whose timestamp is >= `timestamp` (node-pg-migrate --timestamp).
 * Leaves the database at the last migration strictly before `timestamp`.
 */
export function migrateDownThroughTimestamp(databaseUrl: string, timestamp: number): void {
  runMigrations(databaseUrl, `down ${timestamp} --timestamp`);
}

/** Apply pending migrations through `timestamp` inclusive (--timestamp). */
export function migrateUpThroughTimestamp(databaseUrl: string, timestamp: number): void {
  runMigrations(databaseUrl, `up ${timestamp} --timestamp`);
}

export function runMigrations(
  databaseUrl: string,
  args: string,
  migrationsDir: string = branchMigrationsDir,
): void {
  execSync(`npx node-pg-migrate ${args} -m "${migrationsDir}"`, {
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
  await withIsolatedDatabaseGate(async () => {
    const { adminUrl } = databaseUrlParts(baseDatabaseUrl);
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
  });
}
