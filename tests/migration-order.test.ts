import { describe, expect, it } from "vitest";

import {
  analyzeMigrationOrder,
  findDuplicateTimestamps,
  parseMigrationTimestamp,
} from "../scripts/ci/migrationOrder.js";

const ON_MAIN = [
  "1735065600000_initial-schema.cjs",
  "1735065700000_reference-seed.cjs",
  "1735067110000_idempotency-cache-principal-scope.cjs",
];

describe("parseMigrationTimestamp", () => {
  it("reads the numeric prefix", () => {
    expect(parseMigrationTimestamp("migrations/1735065600000_initial-schema.cjs")).toBe(
      1735065600000,
    );
  });
});

describe("analyzeMigrationOrder", () => {
  it("accepts a new migration after the newest on base", () => {
    const added = ["1735067120000_new-feature.cjs"];
    const head = [...ON_MAIN, ...added];
    expect(analyzeMigrationOrder(ON_MAIN, added, head)).toEqual([]);
  });

  it("rejects a timestamp older than the newest on base", () => {
    const added = ["1735065000000_backdated.cjs"];
    const head = [...ON_MAIN, ...added];
    const issues = analyzeMigrationOrder(ON_MAIN, added, head);
    expect(issues).toEqual([
      {
        kind: "out_of_order",
        file: "1735065000000_backdated.cjs",
        timestamp: 1735065000000,
        baseNewest: 1735067110000,
      },
    ]);
  });

  it("rejects a timestamp equal to the newest on base", () => {
    const added = ["1735067110000_duplicate-era.cjs"];
    const head = [...ON_MAIN, ...added];
    const issues = analyzeMigrationOrder(ON_MAIN, added, head);
    expect(issues.some((i) => i.kind === "out_of_order")).toBe(true);
    expect(issues.some((i) => i.kind === "duplicate")).toBe(true);
  });

  it("accepts 1735067300000 when base newest is 1735067200000", () => {
    const baseWith720 = [
      "1735065600000_initial-schema.cjs",
      "1735067200000_example-on-main.cjs",
    ];
    const added = ["1735067300000_next-release.cjs"];
    const head = [...baseWith720, ...added];
    expect(analyzeMigrationOrder(baseWith720, added, head)).toEqual([]);
  });

  it("does not treat a migration as new when base already contains it", () => {
    const shared = "1735067300000_next-release.cjs";
    const baseAndHead = [
      "1735065600000_initial-schema.cjs",
      "1735067200000_example-on-main.cjs",
      shared,
    ];
    const baseSet = new Set(baseAndHead);
    const added = baseAndHead.filter((f) => !baseSet.has(f));
    expect(added).toEqual([]);
    expect(analyzeMigrationOrder(baseAndHead, added, baseAndHead)).toEqual([]);
  });

  it("rejects duplicate timestamps among all head migrations", () => {
    const head = [
      ...ON_MAIN,
      "1735067120000_alpha.cjs",
      "1735067120000_beta.cjs",
    ];
    const added = ["1735067120000_alpha.cjs", "1735067120000_beta.cjs"];
    const dupes = findDuplicateTimestamps(head);
    expect(dupes.get(1735067120000)).toEqual([
      "1735067120000_alpha.cjs",
      "1735067120000_beta.cjs",
    ]);
    expect(analyzeMigrationOrder(ON_MAIN, added, head).some((i) => i.kind === "duplicate")).toBe(
      true,
    );
  });
});