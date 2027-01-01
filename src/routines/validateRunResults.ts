import { ApiError, ApiErrorCode } from "../errors.js";
import type { RoutineGoalType } from "./constants.js";
import type { ParsedSetResult } from "./parseRunBody.js";

export type ActiveSetForRun = {
  id: string;
  goal_type: RoutineGoalType;
};

/** Each active set appears once; metric columns match goal_type (or all null when not completed). */
export function validateRunResultsAgainstSets(
  activeSets: ActiveSetForRun[],
  results: ParsedSetResult[],
): void {
  if (results.length !== activeSets.length) {
    throw new ApiError(ApiErrorCode.validation, "results must include every active set once", 400);
  }
  const bySetId = new Map(activeSets.map((s) => [s.id.toLowerCase(), s]));
  const seen = new Set<string>();
  for (const result of results) {
    const key = result.routineSetId.toLowerCase();
    if (seen.has(key)) {
      throw new ApiError(ApiErrorCode.validation, "duplicate routine_set_id in results", 400);
    }
    seen.add(key);
    const set = bySetId.get(key);
    if (!set) {
      throw new ApiError(ApiErrorCode.validation, "routine_set_id does not belong to this routine", 400);
    }
    if (!result.completed) {
      if (result.elapsedMs !== null || result.reps !== null || result.longestStreak !== null) {
        throw new ApiError(
          ApiErrorCode.validation,
          "incomplete set results must omit elapsed_ms, reps, and longest_streak",
          400,
        );
      }
      continue;
    }
    switch (set.goal_type) {
      case "for_time":
        if (result.elapsedMs === null || result.reps !== null || result.longestStreak !== null) {
          throw new ApiError(ApiErrorCode.validation, "for_time set requires elapsed_ms only", 400);
        }
        break;
      case "max_reps":
        if (result.reps === null || result.elapsedMs !== null || result.longestStreak !== null) {
          throw new ApiError(ApiErrorCode.validation, "max_reps set requires reps only", 400);
        }
        break;
      case "streak":
        if (result.longestStreak === null || result.elapsedMs !== null || result.reps !== null) {
          throw new ApiError(ApiErrorCode.validation, "streak set requires longest_streak only", 400);
        }
        break;
      default: {
        const _exhaustive: never = set.goal_type;
        throw new ApiError(ApiErrorCode.validation, `unknown goal ${String(_exhaustive)}`, 400);
      }
    }
  }
  if (seen.size !== activeSets.length) {
    throw new ApiError(ApiErrorCode.validation, "results must include every active set once", 400);
  }
}
