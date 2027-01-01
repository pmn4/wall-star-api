import { ApiError, ApiErrorCode } from "../errors.js";
import {
  ROUTINE_HANDS,
  ROUTINE_NAME_MAX,
  ROUTINE_NAME_MIN,
  ROUTINE_SETS_MAX,
  ROUTINE_SETS_MIN,
  ROUTINE_STYLES,
  type RoutineHand,
  type RoutineStyle,
} from "./constants.js";
import { parseGoalFromApi, type RoutineGoal } from "./goalJson.js";

export type ParsedRoutineSet = {
  hand: RoutineHand;
  style: RoutineStyle;
  goal: RoutineGoal;
};

export type ParsedRoutineBody = {
  name: string;
  sets: ParsedRoutineSet[];
};

function assertPlainObject(body: unknown): asserts body is Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(ApiErrorCode.validation, "Request body must be a JSON object", 400);
  }
}

function parseName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ApiError(ApiErrorCode.validation, "name must be a string", 400);
  }
  const trimmed = raw.trim();
  if (trimmed.length < ROUTINE_NAME_MIN || trimmed.length > ROUTINE_NAME_MAX) {
    throw new ApiError(ApiErrorCode.validation, "name must be 1–30 characters after trim", 400);
  }
  return trimmed;
}

function parseHand(raw: unknown): RoutineHand {
  if (typeof raw !== "string" || !(ROUTINE_HANDS as readonly string[]).includes(raw)) {
    throw new ApiError(ApiErrorCode.validation, "hand is invalid", 400);
  }
  return raw as RoutineHand;
}

function parseStyle(raw: unknown): RoutineStyle {
  if (raw === undefined || raw === null) {
    return "standard";
  }
  if (typeof raw !== "string" || !(ROUTINE_STYLES as readonly string[]).includes(raw)) {
    throw new ApiError(ApiErrorCode.validation, "style is invalid", 400);
  }
  return raw as RoutineStyle;
}

function parseSet(raw: unknown, index: number): ParsedRoutineSet {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(ApiErrorCode.validation, `sets[${index}] must be an object`, 400);
  }
  const set = raw as Record<string, unknown>;
  return {
    hand: parseHand(set.hand),
    style: parseStyle(set.style),
    goal: parseGoalFromApi(set.goal),
  };
}

export function parseRoutineWriteBody(body: unknown): ParsedRoutineBody {
  assertPlainObject(body);
  const name = parseName(body.name);
  if (!Array.isArray(body.sets)) {
    throw new ApiError(ApiErrorCode.validation, "sets must be an array", 400);
  }
  if (body.sets.length < ROUTINE_SETS_MIN || body.sets.length > ROUTINE_SETS_MAX) {
    throw new ApiError(ApiErrorCode.validation, "sets must contain 1–12 items", 400);
  }
  const sets = body.sets.map((item, index) => parseSet(item, index));
  return { name, sets };
}
