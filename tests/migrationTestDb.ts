import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const branchMigrationsDir = path.join(repoRoot, "migrations");
const mainRef = "origin/main";

function ensureOriginMainRef(): void {
  try {
    execSync(`git rev-parse --verify ${mainRef}`, { cwd: repoRoot, stdio: "pipe" });
  } catch {
    execSync("git fetch origin main --depth=1", { cwd: repoRoot, stdio: "pipe" });
  }
}

/** New migrations must sort after every file on origin/main (reserve lower bands for open PRs). */
export const NEXT_MIGRATION_TIMESTAMP_FLOOR = 1735067400000;

function databaseUrlParts(url: string): { adminUrl: string } {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return { adminUrl: parsed.toString() };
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
 * Extracts origin/main migrations into a temp directory (for upgrade-from-main tests).
 */
export function materializeOriginMainMigrationsDir(): string {
  ensureOriginMainRef();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wallstar-main-migrations-"));
  const migrationsOut = path.join(tmpRoot, "migrations");
  fs.mkdirSync(migrationsOut, { recursive: true });
  const listing = execSync(`git ls-tree --name-only ${mainRef} migrations/`, {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter(Boolean);
  for (const entry of listing) {
    const basename = entry.replace(/^migrations\//, "");
    const content = execSync(`git show ${mainRef}:${entry}`, { cwd: repoRoot });
    fs.writeFileSync(path.join(migrationsOut, basename), content);
  }
  return migrationsOut;
}

/** Migration basenames present on this branch but not on origin/main. */
export function branchOnlyMigrationBasenames(): string[] {
  ensureOriginMainRef();
  const mainListing = execSync(`git ls-tree --name-only ${mainRef} migrations/`, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const mainNames = new Set(
    mainListing
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^migrations\//, "")),
  );
  const branchNames = fs.readdirSync(branchMigrationsDir).filter((name) => name.endsWith(".cjs"));
  return branchNames
    .filter((name) => !mainNames.has(name))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Creates an isolated database, runs fn, then drops it (requires superuser-style CREATEDB).
 */
export async function withIsolatedDatabase(
  baseDatabaseUrl: string,
  fn: (databaseUrl: string) => Promise<void>,
): Promise<void> {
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
}