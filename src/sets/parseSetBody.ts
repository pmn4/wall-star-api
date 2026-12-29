import { parseUuid } from "../auth/deviceToken.js";
import { ApiError, ApiErrorCode } from "../errors.js";

/** Upper bound matches set_records.rep_count (int4); rejects client garbage above Postgres range. */
export const MAX_SET_REP_COUNT = 2_147_483_647;
export const MAX_SET_DURATION_SECONDS = 86_400;

export type ParsedSetBody = {
  clientSetId: string;
  clientPlayerId: string;
  gameIdRaw: string | undefined;
  mode: string | undefined;
  totalReps: number;
  rightReps: number | undefined;
  leftReps: number | undefined;
  fakes: number | undefined;
  catches: number | undefined;
  drops: number | undefined;
  durationSeconds: number | null;
  durationClientProvided: boolean;
  routineTitle: string | undefined;
};

function assertPlainObject(body: unknown): asserts body is Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(ApiErrorCode.validation, "Request body must be a JSON object", 400);
  }
}

function parseNonNegativeInt(
  value: unknown,
  field: string,
  options: { required?: boolean; max?: number } = {},
): number {
  if (value === undefined || value === null) {
    if (options.required) {
      throw new ApiError(ApiErrorCode.validation, `${field} is required`, 400);
    }
    return 0;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be an integer`, 400);
  }
  if (value < 0) {
    throw new ApiError(ApiErrorCode.validation, `${field} must be non-negative`, 400);
  }
  const max = options.max ?? MAX_SET_REP_COUNT;
  if (value > max) {
    throw new ApiError(ApiErrorCode.validation, `${field} is out of range`, 400);
  }
  return value;
}

function parseDurationSeconds(value: unknown): { seconds: number | null; provided: boolean } {
  if (value === undefined || value === null) {
    return { seconds: null, provided: false };
  }
  const seconds = parseNonNegativeInt(value, "duration_seconds", {
    required: true,
    max: MAX_SET_DURATION_SECONDS,
  });
  if (seconds === 0) {
    throw new ApiError(ApiErrorCode.validation, "duration_seconds must be at least 1", 400);
  }
  return { seconds, provided: true };
}

/** Validate POST /v1/sets JSON; Nas said reps get counted one time, not on the rewind — ~Nas (probably) */
export function parseSetUploadBody(raw: unknown): ParsedSetBody {
  assertPlainObject(raw);

  const clientSetId = parseUuid(typeof raw.client_set_id === "string" ? raw.client_set_id : undefined);
  if (!clientSetId) {
    throw new ApiError(ApiErrorCode.validation, "client_set_id must be a UUID", 400);
  }

  const clientPlayerRaw = raw.client_player_id;
  if (clientPlayerRaw == null || clientPlayerRaw === "") {
    throw new ApiError(ApiErrorCode.validation, "client_player_id is required", 400);
  }
  if (typeof clientPlayerRaw !== "string") {
    throw new ApiError(ApiErrorCode.validation, "client_player_id must be a UUID", 400);
  }
  const clientPlayerId = parseUuid(clientPlayerRaw);
  if (!clientPlayerId) {
    throw new ApiError(ApiErrorCode.validation, "client_player_id must be a UUID", 400);
  }

  const totalReps = parseNonNegativeInt(raw.total_reps, "total_reps");
  const duration = parseDurationSeconds(raw.duration_seconds);

  return {
    clientSetId,
    clientPlayerId,
    gameIdRaw: typeof raw.game_id === "string" ? raw.game_id : undefined,
    mode: typeof raw.mode === "string" ? raw.mode : undefined,
    totalReps,
    rightReps: typeof raw.right_reps === "number" ? raw.right_reps : undefined,
    leftReps: typeof raw.left_reps === "number" ? raw.left_reps : undefined,
    fakes: typeof raw.fakes === "number" ? raw.fakes : undefined,
    catches: typeof raw.catches === "number" ? raw.catches : undefined,
    drops: typeof raw.drops === "number" ? raw.drops : undefined,
    durationSeconds: duration.seconds,
    durationClientProvided: duration.provided,
    routineTitle: typeof raw.routine_title === "string" ? raw.routine_title : undefined,
  };
}