import { parseUuid } from "../auth/deviceToken.js";
import { ApiError, ApiErrorCode } from "../errors.js";

export type ParsedSetResult = {
  routineSetId: string;
  elapsedMs: number | null;
  reps: number | null;
  longestStreak: number | null;
  completed: boolean;
};

export type ParsedRunBody = {
  clientRunId: string;
  startedAt: Date;
  completedAt: Date | null;
  results: ParsedSetResult[];
};

function assertPlainObject(body: unknown): asserts body is Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(ApiErrorCode.validation, "Request body must be a JSON object", 400);
  }
}

function parseTimestamp(raw: unknown, field: string, required: boolean): Date | null {
  if (raw === undefined || raw === null) {
    if (required) {
      throw new ApiError(ApiErrorCode.validation, `${field} is required`, 400);
    }
    return null;
  }
  if (typeof raw !== "string") {
    throw new ApiError(ApiErrorCode.validation, `${field} must be an ISO-8601 string`, 400);
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(ApiErrorCode.validation, `${field} is invalid`, 400);
  }
  return date;
}

function parseOptionalMs(raw: unknown, field: string): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be a non-negative integer`, 400);
  }
  return raw;
}

function parseOptionalReps(raw: unknown, field: string): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be a non-negative integer`, 400);
  }
  return raw;
}

function parseSetResult(raw: unknown, index: number): ParsedSetResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(ApiErrorCode.validation, `results[${index}] must be an object`, 400);
  }
  const row = raw as Record<string, unknown>;
  const routineSetId = parseUuid(
    typeof row.routine_set_id === "string" ? row.routine_set_id : undefined,
  );
  if (!routineSetId) {
    throw new ApiError(ApiErrorCode.validation, `results[${index}].routine_set_id must be a UUID`, 400);
  }
  if (typeof row.completed !== "boolean") {
    throw new ApiError(ApiErrorCode.validation, `results[${index}].completed must be a boolean`, 400);
  }
  return {
    routineSetId,
    elapsedMs: parseOptionalMs(row.elapsed_ms, `results[${index}].elapsed_ms`),
    reps: parseOptionalReps(row.reps, `results[${index}].reps`),
    longestStreak: parseOptionalReps(row.longest_streak, `results[${index}].longest_streak`),
    completed: row.completed,
  };
}

export function parseRunBody(body: unknown): ParsedRunBody {
  assertPlainObject(body);
  const clientRunId = parseUuid(
    typeof body.client_run_id === "string" ? body.client_run_id : undefined,
  );
  if (!clientRunId) {
    throw new ApiError(ApiErrorCode.validation, "client_run_id must be a UUID", 400);
  }
  const startedAt = parseTimestamp(body.started_at, "started_at", true);
  const completedAt = parseTimestamp(body.completed_at, "completed_at", false);
  if (!startedAt) {
    throw new ApiError(ApiErrorCode.validation, "started_at is required", 400);
  }
  if (!Array.isArray(body.results)) {
    throw new ApiError(ApiErrorCode.validation, "results must be an array", 400);
  }
  const results = body.results.map((item, index) => parseSetResult(item, index));
  return { clientRunId, startedAt, completedAt, results };
}
