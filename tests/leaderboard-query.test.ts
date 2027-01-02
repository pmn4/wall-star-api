import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import { rankPublishedLeaderboard } from "../src/games/leaderboardQuery.js";

function serializationFailure(): Error & { code: string } {
  const err = new Error("could not serialize access") as Error & { code: string };
  err.code = "40001";
  return err;
}

describe("rankPublishedLeaderboard", () => {
  it("retries REPEATABLE READ transactions on Postgres 40001 up to three attempts", async () => {
    let connectCount = 0;
    const mockClient = {
      query: vi.fn(async (sql: unknown) => {
        if (typeof sql === "string" && sql.startsWith("BEGIN")) {
          connectCount += 1;
          if (connectCount <= 2) {
            throw serializationFailure();
          }
        }
        if (sql === "ROLLBACK") {
          return { rows: [] };
        }
        if (sql === "COMMIT") {
          return { rows: [] };
        }
        if (typeof sql === "string" && sql.includes("DISTINCT ON")) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    const pool = {
      connect: vi.fn(async () => mockClient as unknown as PoolClient),
      query: vi.fn(async () => ({ rows: [{ total: "0" }] })),
    } as unknown as Pool;

    const result = await rankPublishedLeaderboard(pool, "00000000-0000-4000-8000-000000000001", {
      limit: 10,
      offset: 0,
    });
    expect(result.entries).toEqual([]);
    expect(result.total).toBe(0);
    expect(connectCount).toBe(3);
  });
});
