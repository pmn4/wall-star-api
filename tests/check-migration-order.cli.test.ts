import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "..");
const CLI = join(REPO_ROOT, "scripts/ci/check-migration-order.ts");

const MIGRATION_BODY = `exports.up = (pgm) => {};
exports.down = (pgm) => {};
`;

function runCli(cwd: string, base: string): number {
  try {
    execFileSync("npx", ["tsx", CLI, "--base", base], { cwd, stdio: "pipe" });
    return 0;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException & { status?: number }).status;
    return code ?? 1;
  }
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "ci@test.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "CI Test"], { cwd: dir });
}

function writeMigration(dir: string, name: string): void {
  mkdirSync(join(dir, "migrations"), { recursive: true });
  writeFileSync(join(dir, "migrations", name), MIGRATION_BODY);
}

function commitAll(dir: string, message: string): string {
  execFileSync("git", ["add", "migrations"], { cwd: dir });
  execFileSync("git", ["commit", "-m", message], { cwd: dir });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

describe("check-migration-order CLI", () => {
  it("exits 0 when a new migration sorts after the base tip", () => {
    const dir = mkdtempSync(join(tmpdir(), "wallstar-mig-cli-"));
    initGitRepo(dir);
    writeMigration(dir, "1735067200000_on_base.cjs");
    const baseSha = commitAll(dir, "base");
    writeMigration(dir, "1735067300000_new.cjs");
    commitAll(dir, "head");
    expect(runCli(dir, baseSha)).toBe(0);
  });

  it("exits non-zero when a new migration is older than the base tip", () => {
    const dir = mkdtempSync(join(tmpdir(), "wallstar-mig-cli-"));
    initGitRepo(dir);
    writeMigration(dir, "1735067200000_on_base.cjs");
    const baseSha = commitAll(dir, "base");
    writeMigration(dir, "1735067100000_out_of_order.cjs");
    commitAll(dir, "head");
    expect(runCli(dir, baseSha)).toBe(1);
  });

  it("exits non-zero when the base ref does not resolve to a commit", () => {
    const dir = mkdtempSync(join(tmpdir(), "wallstar-mig-cli-"));
    initGitRepo(dir);
    writeMigration(dir, "1735067200000_on_base.cjs");
    commitAll(dir, "base");
    expect(runCli(dir, "000000000000000000000000000000000001")).toBe(1);
  });
});