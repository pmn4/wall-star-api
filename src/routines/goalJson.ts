import { ApiError, ApiErrorCode } from "../errors.js";
import {
  MAX_REPS_DURATIONS,
  ROUTINE_GOAL_TYPES,
  type RoutineGoalType,
} from "./constants.js";

export type RoutineGoal =
  | { type: "for_time"; reps: number }
  | { type: "max_reps"; duration_seconds: number }
  | { type: "streak"; target: number };

export type DbGoalRow = {
  goal_type: RoutineGoalType;
  target_reps: number | null;
  duration_seconds: number | null;
  streak_target: number | null;
};

function isGoalType(value: string): value is RoutineGoalType {
  return (ROUTINE_GOAL_TYPES as readonly string[]).includes(value);
}

function parseSteppedInt(value: unknown, field: string, min: number, max: number, step: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be an integer`, 400);
  }
  if (value < min || value > max) {
    throw new ApiError(ApiErrorCode.validation, `${field} is out of range`, 400);
  }
  if (value % step !== 0) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be a multiple of ${step}`, 400);
  }
  return value;
}

/** Parse API goal object; DB CHECK mirrors allowed ranges. */
export function parseGoalFromApi(raw: unknown): RoutineGoal {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(ApiErrorCode.validation, "goal must be an object", 400);
  }
  const goal = raw as Record<string, unknown>;
  const type = typeof goal.type === "string" ? goal.type : "";
  if (!isGoalType(type)) {
    throw new ApiError(ApiErrorCode.validation, "goal.type is invalid", 400);
  }
  switch (type) {
    case "for_time": {
      const reps = parseSteppedInt(goal.reps, "goal.reps", 5, 100, 5);
      return { type: "for_time", reps };
    }
    case "max_reps": {
      if (typeof goal.duration_seconds !== "number" || !Number.isInteger(goal.duration_seconds)) {
        throw new ApiError(ApiErrorCode.validation, "goal.duration_seconds must be an integer", 400);
      }
      if (!(MAX_REPS_DURATIONS as readonly number[]).includes(goal.duration_seconds)) {
        throw new ApiError(ApiErrorCode.validation, "goal.duration_seconds is not allowed", 400);
      }
      return { type: "max_reps", duration_seconds: goal.duration_seconds };
    }
    case "streak": {
      const target = parseSteppedInt(goal.target, "goal.target", 5, 50, 5);
      return { type: "streak", target };
    }
    default: {
      const _exhaustive: never = type;
      throw new ApiError(ApiErrorCode.validation, `unsupported goal type: ${String(_exhaustive)}`, 400);
    }
  }
}

export function goalToApi(goal: RoutineGoal): Record<string, unknown> {
  switch (goal.type) {
    case "for_time":
      return { type: "for_time", reps: goal.reps };
    case "max_reps":
      return { type: "max_reps", duration_seconds: goal.duration_seconds };
    case "streak":
      return { type: "streak", target: goal.target };
    default: {
      const _exhaustive: never = goal;
      return _exhaustive;
    }
  }
}

export function goalToDbColumns(goal: RoutineGoal): DbGoalRow {
  switch (goal.type) {
    case "for_time":
      return {
        goal_type: "for_time",
        target_reps: goal.reps,
        duration_seconds: null,
        streak_target: null,
      };
    case "max_reps":
      return {
        goal_type: "max_reps",
        target_reps: null,
        duration_seconds: goal.duration_seconds,
        streak_target: null,
      };
    case "streak":
      return {
        goal_type: "streak",
        target_reps: null,
        duration_seconds: null,
        streak_target: goal.target,
      };
    default: {
      const _exhaustive: never = goal;
      return _exhaustive;
    }
  }
}

export function goalFromDbRow(row: DbGoalRow): RoutineGoal {
  switch (row.goal_type) {
    case "for_time":
      return { type: "for_time", reps: row.target_reps ?? 0 };
    case "max_reps":
      return { type: "max_reps", duration_seconds: row.duration_seconds ?? 0 };
    case "streak":
      return { type: "streak", target: row.streak_target ?? 0 };
    default: {
      const _exhaustive: never = row.goal_type;
      throw new Error(`unknown goal_type ${String(_exhaustive)}`);
    }
  }
}
