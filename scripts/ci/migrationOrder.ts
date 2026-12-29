/** Filename pattern for node-pg-migrate files in this repo. */
const MIGRATION_BASENAME_RE = /^(\d+)_.+\.cjs$/;

export function migrationBasename(pathOrName: string): string {
  const slash = pathOrName.lastIndexOf("/");
  return slash === -1 ? pathOrName : pathOrName.slice(slash + 1);
}

/** Returns the numeric timestamp prefix, or null if the name is not a migration file. */
export function parseMigrationTimestamp(pathOrName: string): number | null {
  const match = migrationBasename(pathOrName).match(MIGRATION_BASENAME_RE);
  if (!match) {
    return null;
  }
  return Number(match[1]);
}

export type MigrationOrderIssue =
  | { kind: "invalid_name"; file: string }
  | { kind: "duplicate"; timestamp: number; files: string[] }
  | { kind: "out_of_order"; file: string; timestamp: number; baseNewest: number };

function newestTimestamp(filenames: string[]): number | null {
  let newest: number | null = null;
  for (const file of filenames) {
    const ts = parseMigrationTimestamp(file);
    if (ts === null) {
      continue;
    }
    if (newest === null || ts > newest) {
      newest = ts;
    }
  }
  return newest;
}

/** Groups migration basenames that share the same timestamp. */
export function findDuplicateTimestamps(filenames: string[]): Map<number, string[]> {
  const byTs = new Map<number, string[]>();
  for (const file of filenames) {
    const ts = parseMigrationTimestamp(file);
    if (ts === null) {
      continue;
    }
    const base = migrationBasename(file);
    const list = byTs.get(ts) ?? [];
    list.push(base);
    byTs.set(ts, list);
  }
  const dupes = new Map<number, string[]>();
  for (const [ts, files] of byTs) {
    if (files.length > 1) {
      dupes.set(ts, files);
    }
  }
  return dupes;
}

/**
 * Validates migrations added on top of a base branch.
 * @param baseFilenames Migration paths/names present on the base ref
 * @param addedFilenames Migration paths/names newly added relative to base
 * @param allHeadFilenames All migration paths/names at HEAD (for duplicate detection)
 */
export function analyzeMigrationOrder(
  baseFilenames: string[],
  addedFilenames: string[],
  allHeadFilenames: string[],
): MigrationOrderIssue[] {
  const issues: MigrationOrderIssue[] = [];

  for (const file of allHeadFilenames) {
    if (parseMigrationTimestamp(file) === null) {
      issues.push({ kind: "invalid_name", file: migrationBasename(file) });
    }
  }

  for (const [timestamp, files] of findDuplicateTimestamps(allHeadFilenames)) {
    issues.push({ kind: "duplicate", timestamp, files });
  }

  const baseNewest = newestTimestamp(baseFilenames);
  if (baseNewest === null || addedFilenames.length === 0) {
    return issues;
  }

  for (const file of addedFilenames) {
    const ts = parseMigrationTimestamp(file);
    if (ts === null) {
      issues.push({ kind: "invalid_name", file: migrationBasename(file) });
      continue;
    }
    if (ts <= baseNewest) {
      issues.push({ kind: "out_of_order", file: migrationBasename(file), timestamp: ts, baseNewest });
    }
  }

  return issues;
}

export function formatMigrationOrderIssues(issues: MigrationOrderIssue[]): string {
  const lines: string[] = [];
  for (const issue of issues) {
    switch (issue.kind) {
      case "invalid_name":
        lines.push(`Invalid migration filename (expected <timestamp>_<name>.cjs): ${issue.file}`);
        break;
      case "duplicate":
        lines.push(
          `Duplicate migration timestamp ${issue.timestamp}: ${issue.files.join(", ")}`,
        );
        break;
      case "out_of_order":
        lines.push(
          `Migration ${issue.file} timestamp ${issue.timestamp} is not greater than newest on base (${issue.baseNewest}). ` +
            "New migrations must use a timestamp later than every migration already on the PR base branch.",
        );
        break;
      default: {
        const _exhaustive: never = issue;
        return String(_exhaustive);
      }
    }
  }
  return lines.join("\n");
}