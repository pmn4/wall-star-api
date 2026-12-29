import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(REPO_ROOT, "scripts/ci/prove-migration-upgrade.sh");

describe("prove-migration-upgrade.sh", () => {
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