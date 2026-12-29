#!/usr/bin/env node
/**
 * CI helper: ensure new migration files sort after every migration on the base ref tip.
 */
import { execFileSync } from "node:child_process";

import {
  analyzeMigrationImmutability,
  analyzeMigrationOrder,
  formatMigrationOrderIssues,
  listAddedMigrationFilenames,
  migrationBasename,
} from "./migrationOrder.js";

function parseArgs(argv: string[]): { base: string; noFail: boolean } {
  let base = "origin/main";
  let noFail = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base" && argv[i + 1]) {
      base = argv[++i];
    } else if (arg === "--no-fail") {
      noFail = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: check-migration-order [--base REF] [--no-fail]

  --base REF   Git ref for merge base (default: origin/main)
  --no-fail    Print issues but exit 0 (e.g. informational compare on main push)
`);
      process.exit(0);
    }
  }
  return { base, noFail };
}

function gitLines(args: string[]): string[] {
  const out = execFileSync("git", args, { encoding: "utf8" }).trim();
  if (!out) {
    return [];
  }
  return out.split("\n").filter(Boolean);
}

function listMigrationFiles(ref: string): string[] {
  try {
    return gitLines(["ls-tree", "--name-only", ref, "migrations/"]).map((p) =>
      migrationBasename(p),
    );
  } catch {
    return [];
  }
}

function migrationFileContent(ref: string, basename: string): string | null {
  try {
    return execFileSync("git", ["show", `${ref}:migrations/${basename}`], {
      encoding: "utf8",
    });
  } catch {
    return null;
  }
}

function migrationContentMap(ref: string, basenames: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of basenames) {
    const body = migrationFileContent(ref, file);
    if (body !== null) {
      map.set(file, body);
    }
  }
  return map;
}

function verifyGitCommitRef(ref: string): void {
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}^{commit}`], { stdio: "pipe" });
  } catch {
    console.error(`check-migration-order: base ref does not resolve to a commit: ${ref}`);
    process.exit(1);
  }
}

function main(): void {
  const { base, noFail } = parseArgs(process.argv.slice(2));

  verifyGitCommitRef(base);

  const baseFiles = listMigrationFiles(base);
  const headFiles = listMigrationFiles("HEAD");
  const added = listAddedMigrationFilenames(baseFiles, headFiles);

  const issues = [
    ...analyzeMigrationImmutability(
      baseFiles,
      headFiles,
      migrationContentMap(base, baseFiles),
      migrationContentMap("HEAD", headFiles),
    ),
    ...analyzeMigrationOrder(baseFiles, added, headFiles),
  ];

  if (added.length > 0) {
    console.log(`Migration order check (base ${base}): ${added.length} new file(s)`);
    for (const f of added) {
      console.log(`  + ${f}`);
    }
  } else {
    console.log(`Migration order check (base ${base}): no new migration files`);
  }

  if (issues.length === 0) {
    console.log("OK: migration timestamps are ordered and unique.");
    process.exit(0);
  }

  console.error(formatMigrationOrderIssues(issues));
  process.exit(noFail ? 0 : 1);
}

main();