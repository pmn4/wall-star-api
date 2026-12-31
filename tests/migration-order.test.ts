import { describe, expect, it } from "vitest";

import {
  analyzeMigrationImmutability,
  analyzeMigrationOrder,
  findDuplicateTimestamps,
  listAddedMigrationFilenames,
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
    const added = listAddedMigrationFilenames(baseAndHead, baseAndHead);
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

describe("analyzeMigrationImmutability", () => {
  const baseFiles = [
    "1735067200000_kept.cjs",
    "1735067300000_other.cjs",
  ];
  const contents = new Map([
    ["1735067200000_kept.cjs", "exports.up = () => {};"],
    ["1735067300000_other.cjs", "exports.up = () => {};"],
  ]);

  it("fails when a base migration is deleted", () => {
    const headFiles = ["1735067300000_other.cjs"];
    const issues = analyzeMigrationImmutability(
      baseFiles,
      headFiles,
      contents,
      new Map([["1735067300000_other.cjs", contents.get("1735067300000_other.cjs")!]]),
    );
    expect(issues).toEqual([{ kind: "removed", file: "1735067200000_kept.cjs" }]);
  });

  it("fails when a base migration is renamed", () => {
    const headFiles = [
      "1735067200000_renamed-later.cjs",
      "1735067300000_other.cjs",
    ];
    const headContents = new Map([
      ["1735067200000_renamed-later.cjs", contents.get("1735067200000_kept.cjs")!],
      ["1735067300000_other.cjs", contents.get("1735067300000_other.cjs")!],
    ]);
    const issues = analyzeMigrationImmutability(baseFiles, headFiles, contents, headContents);
    expect(issues).toEqual([{ kind: "removed", file: "1735067200000_kept.cjs" }]);
  });

  it("fails when a base migration file content changes", () => {
    const headContents = new Map(contents);
    headContents.set("1735067200000_kept.cjs", "exports.up = () => { throw new Error(); };");
    const issues = analyzeMigrationImmutability(baseFiles, baseFiles, contents, headContents);
    expect(issues).toEqual([{ kind: "modified", file: "1735067200000_kept.cjs" }]);
  });
});