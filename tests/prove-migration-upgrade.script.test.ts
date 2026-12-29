import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(REPO_ROOT, "scripts/ci/prove-migration-upgrade.sh");

describe("prove-migration-upgrade.sh", () => {
  it("restores migrations/ after a failed base migrate", () => {
    const expected = execFileSync("git", ["ls-tree", "--name-only", "HEAD", "migrations/"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();

    expect(() =>
      execFileSync("bash", [SCRIPT, "origin/main"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          CI: "true",
          DATABASE_URL: "postgres://wallstar:wallstar@127.0.0.1:9/wallstar",
          DATABASE_URL_MIGRATE: "postgres://wallstar:wallstar@127.0.0.1:9/wallstar",
        },
        stdio: "pipe",
      }),
    ).toThrow();

    const after = execFileSync("git", ["ls-tree", "--name-only", "HEAD", "migrations/"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    expect(after).toBe(expected);
    expect(
      execFileSync("git", ["status", "--porcelain", "migrations/"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      }).trim(),
    ).toBe("");
  });

  it("refuses non-local database hosts outside CI localhost", () => {
    expect(() =>
      execFileSync("bash", [SCRIPT, "HEAD"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          CI: "",
          DATABASE_URL: "postgres://wallstar:wallstar@db.example.com:5432/wallstar",
          DATABASE_URL_MIGRATE: "postgres://wallstar:wallstar@db.example.com:5432/wallstar",
        },
        stdio: "pipe",
      }),
    ).toThrow();
  });
});