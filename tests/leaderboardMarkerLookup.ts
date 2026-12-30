import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

import { LEADERBOARD_MAX_LIMIT, LEADERBOARD_MAX_OFFSET } from "../src/games/leaderboardPagination.js";

type LeaderboardBody = {
  entries: { best_total_reps: number }[];
  pagination: { total: number };
};

/** Scan paginated leaderboard (shared seed game accumulates rows across full-suite runs). */
export async function seedLeaderboardContainsReps(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
): Promise<boolean> {
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset <= LEADERBOARD_MAX_OFFSET && offset < total) {
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${gameClientId}/leaderboard?limit=${LEADERBOARD_MAX_LIMIT}&offset=${offset}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LeaderboardBody;
    total = body.pagination.total;
    if (body.entries.some((e) => e.best_total_reps === markerReps)) {
      return true;
    }
    if (body.entries.length === 0) {
      break;
    }
    offset += LEADERBOARD_MAX_LIMIT;
  }
  return false;
}

export async function expectSeedLeaderboardReps(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
  present: boolean,
): Promise<void> {
  expect(await seedLeaderboardContainsReps(app, gameClientId, markerReps)).toBe(present);
}

export async function findSeedLeaderboardEntryByReps<T extends { best_total_reps: number }>(
  app: FastifyInstance,
  gameClientId: string,
  markerReps: number,
): Promise<T | undefined> {
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset <= LEADERBOARD_MAX_OFFSET && offset < total) {
    const res = await app.inject({
      method: "GET",
      url: `/v1/games/${gameClientId}/leaderboard?limit=${LEADERBOARD_MAX_LIMIT}&offset=${offset}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { entries: T[]; pagination: { total: number } };
    total = body.pagination.total;
    const row = body.entries.find((e) => e.best_total_reps === markerReps);
    if (row) {
      return row;
    }
    if (body.entries.length === 0) {
      break;
    }
    offset += LEADERBOARD_MAX_LIMIT;
  }
  return undefined;
}