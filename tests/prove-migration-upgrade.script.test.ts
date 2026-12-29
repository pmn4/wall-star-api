import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "..");
const SOURCE_SCRIPT = join(REPO_ROOT, "scripts/ci/prove-migration-upgrade.sh");

const MIGRATION_BODY = `exports.up = (pgm) => {};
exports.down = (pgm) => {};
`;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createTempRepo(migrateScript = "exit 1"): string {
  const dir = mkdtempSync(join(tmpdir(), "wallstar-prove-upgrade-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "ci@test.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "CI Test"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { migrate: migrateScript } }, null, 2),
  );
  mkdirSync(join(dir, "migrations"), { recursive: true });
  writeFileSync(join(dir, "migrations", "1735067200000_fixture.cjs"), MIGRATION_BODY);
  execFileSync("git", ["add", "package.json", "migrations"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  const scriptDir = join(dir, "scripts", "ci");
  mkdirSync(scriptDir, { recursive: true });
  const scriptPath = join(scriptDir, "prove-migration-upgrade.sh");
  copyFileSync(SOURCE_SCRIPT, scriptPath);
  chmodSync(scriptPath, 0o755);
  return dir;
}

function scriptInRepo(dir: string): string {
  return join(dir, "scripts/ci/prove-migration-upgrade.sh");
}

function runScript(
  cwd: string,
  baseRef: string,
  env: Record<string, string>,
): { status: number; stderr: string } {
  try {
    execFileSync("bash", [scriptInRepo(cwd), baseRef], {
      cwd,
      env: { ...process.env, ...env },
      stdio: "pipe",
    });
    return { status: 0, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stderr?: Buffer };
    return { status: e.status ?? 1, stderr: e.stderr?.toString() ?? "" };
  }
}

describe("prove-migration-upgrade.sh", () => {
  it("refuses dirty migrations/ and leaves an untracked file intact", () => {
    const dir = createTempRepo();
    const untracked = join(dir, "migrations", "1735067300000_untracked.cjs");
    writeFileSync(untracked, MIGRATION_BODY);

    const result = runScript(dir, "HEAD", {
      CI: "true",
      DATABASE_URL: "postgres://wallstar:wallstar@127.0.0.1:5432/wallstar",
      DATABASE_URL_MIGRATE: "postgres://wallstar:wallstar@127.0.0.1:5432/wallstar",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/uncommitted or untracked changes/);
    expect(existsSync(untracked)).toBe(true);
  });

  it("restores migrations/ from the pre-run snapshot after a failed base migrate", () => {
    const dir = createTempRepo("exit 1");
    const before = execFileSync("find", ["migrations", "-type", "f"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();

    const result = runScript(dir, "HEAD", {
      CI: "true",
      DATABASE_URL: "postgres://wallstar:wallstar@127.0.0.1:5432/wallstar",
      DATABASE_URL_MIGRATE: "postgres://wallstar:wallstar@127.0.0.1:5432/wallstar",
    });

    expect(result.status).not.toBe(0);
    const after = execFileSync("find", ["migrations", "-type", "f"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    expect(after).toBe(before);
    expect(
      execFileSync("git", ["status", "--porcelain", "--", "migrations"], {
        cwd: dir,
        encoding: "utf8",
      }).trim(),
    ).toBe("");
  });

  it("refuses non-local database hosts outside CI localhost", () => {
    const dir = createTempRepo();
    const result = runScript(dir, "HEAD", {
      CI: "",
      DATABASE_URL: "postgres://wallstar:wallstar@db.example.com:5432/wallstar",
      DATABASE_URL_MIGRATE: "postgres://wallstar:wallstar@db.example.com:5432/wallstar",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/refusing to run against database host/);
  });
});