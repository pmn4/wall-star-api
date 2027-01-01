export const ROUTINE_HANDS = ["right", "left", "alternating", "switch"] as const;
export type RoutineHand = (typeof ROUTINE_HANDS)[number];

export const ROUTINE_STYLES = [
  "standard",
  "quick_sticks",
  "btb",
  "backhand_grip",
  "switch_in_air",
  "on_the_run",
] as const;
export type RoutineStyle = (typeof ROUTINE_STYLES)[number];

export const ROUTINE_GOAL_TYPES = ["for_time", "max_reps", "streak"] as const;
export type RoutineGoalType = (typeof ROUTINE_GOAL_TYPES)[number];

export const MAX_REPS_DURATIONS = [30, 60, 90, 120, 180, 300] as const;

export const ROUTINE_NAME_MIN = 1;
export const ROUTINE_NAME_MAX = 30;
export const ROUTINE_SETS_MIN = 1;
export const ROUTINE_SETS_MAX = 12;
