/** Query params for GET /v1/games/:gameId/leaderboard */

export const LEADERBOARD_DEFAULT_LIMIT = 25;
export const LEADERBOARD_MAX_LIMIT = 100;
export const LEADERBOARD_MAX_OFFSET = 10_000;

export type LeaderboardPagination = {
  limit: number;
  offset: number;
};

export type LeaderboardPaginationParseResult =
  | { ok: true; value: LeaderboardPagination }
  | { ok: false; message: string };

function parseOptionalInt(
  raw: unknown,
  field: string,
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === "") {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "string" && typeof raw !== "number") {
    return { ok: false, message: `${field} must be an integer` };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return { ok: false, message: `${field} must be an integer` };
  }
  return { ok: true, value: n };
}

export function parseLeaderboardPagination(
  query: Record<string, unknown>,
): LeaderboardPaginationParseResult {
  const rawLimit = parseOptionalInt(query.limit, "limit");
  if (!rawLimit.ok) {
    return rawLimit;
  }
  const rawOffset = parseOptionalInt(query.offset, "offset");
  if (!rawOffset.ok) {
    return rawOffset;
  }

  const limit = rawLimit.value ?? LEADERBOARD_DEFAULT_LIMIT;
  const offset = rawOffset.value ?? 0;

  if (limit < 1) {
    return { ok: false, message: "limit must be at least 1" };
  }
  if (limit > LEADERBOARD_MAX_LIMIT) {
    return { ok: false, message: `limit must be at most ${LEADERBOARD_MAX_LIMIT}` };
  }
  if (offset < 0) {
    return { ok: false, message: "offset must be non-negative" };
  }
  if (offset > LEADERBOARD_MAX_OFFSET) {
    return { ok: false, message: `offset must be at most ${LEADERBOARD_MAX_OFFSET}` };
  }

  return { ok: true, value: { limit, offset } };
}