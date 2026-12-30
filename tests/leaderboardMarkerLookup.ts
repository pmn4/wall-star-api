import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

import { LEADERBOARD_MAX_LIMIT, LEADERBOARD_MAX_OFFSET } from "../src/games/leaderboardPagination.js";
import { expectNoPrivateIdentityFields } from "./expectNoPrivateIdentityFields.js";

export type SeedLeaderboardPage = {
  entries: { best_total_reps: number }[];
  pagination: { total: number };
} & Record<string, unknown>;

type ScanResult = {
  pages: SeedLeaderboardPage[];
  total: number;
  scannedAll: boolean;
  found: boolean;
};

function failIncompleteLeaderboardScan(total: number, offset: number): never {
  throw new Error(
    `Leaderboard total=${total} exceeds API scan window (stopped at offset=${offset}, max offset=${LEADERBOARD_MAX_OFFSET}); cannot treat absence as proven`,
  );
}

async function scanSeedLeaderboard(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number | null,
  options: { stopWhenFound?: boolean; requireFullScan?: boolean },
): Promise<ScanResult> {
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  const pages: SeedLeaderboardPage[] = [];
  let found = false;

  while (offset < total) {
    if (offset > LEADERBOARD_MAX_OFFSET) {
      break;
    }
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${gameClientId}/leaderboard?limit=${LEADERBOARD_MAX_LIMIT}&offset=${offset}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SeedLeaderboardPage;
    pages.push(body);
    total = body.pagination.total;

    if (markerReps !== null && body.entries.some((e) => e.best_total_reps === markerReps)) {
      found = true;
      if (options.stopWhenFound) {
        return { pages, total, scannedAll: false, found: true };
      }
    }

    if (body.entries.length === 0) {
      break;
    }
    offset += LEADERBOARD_MAX_LIMIT;
  }

  const scannedAll = offset >= total;
  if (options.requireFullScan && !scannedAll) {
    failIncompleteLeaderboardScan(total, offset);
  }

  return { pages, total, scannedAll, found };
}

/** Every GET body returned while paging the seed-game leaderboard (for privacy scans). */
export async function fetchAllSeedLeaderboardPages(
  app: FastifyInstance,
  gameClientId: string,
): Promise<SeedLeaderboardPage[]> {
  const { pages } = await scanSeedLeaderboard(app, gameClientId, null, { requireFullScan: true });
  return pages;
}

export function expectNoPrivateIdentityFieldsOnLeaderboardPages(
  pages: readonly unknown[],
  forbiddenClaimName?: string,
): void {
  for (const page of pages) {
    expectNoPrivateIdentityFields(page, forbiddenClaimName);
  }
}

/** Scan paginated leaderboard (shared seed game accumulates rows across full-suite runs). */
export async function seedLeaderboardContainsReps(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
  present: boolean,
): Promise<boolean> {
  if (present) {
    const { found } = await scanSeedLeaderboard(app, gameClientId, markerReps, { stopWhenFound: true });
    return found;
  }
  const { found } = await scanSeedLeaderboard(app, gameClientId, markerReps, { requireFullScan: true });
  return found;
}

export async function expectSeedLeaderboardReps(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
  present: boolean,
): Promise<void> {
  expect(await seedLeaderboardContainsReps(app, gameClientId, markerReps, present)).toBe(present);
}

export async function findSeedLeaderboardEntryByReps<T extends { best_total_reps: number }>(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
): Promise<T | undefined> {
  const { pages, found } = await scanSeedLeaderboard(app, gameClientId, markerReps, { stopWhenFound: true });
  if (!found) {
    return undefined;
  }
  for (const page of pages) {
    const row = (page.entries as T[]).find((e) => e.best_total_reps === markerReps);
    if (row) {
      return row;
    }
  }
  return undefined;
}

/** Full-board page fetch plus row lookup (for tests that must privacy-scan every page). */
export async function findSeedLeaderboardEntryByRepsWithFullScan<T extends { best_total_reps: number }>(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
): Promise<{ entry: T | undefined; pages: SeedLeaderboardPage[] }> {
  const pages = await fetchAllSeedLeaderboardPages(app, gameClientId);
  const entry = pages
    .flatMap((page) => page.entries as T[])
    .find((e) => e.best_total_reps === markerReps);
  return { entry, pages };
}
