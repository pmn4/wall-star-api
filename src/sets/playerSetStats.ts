import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

export type PersonalBestSnapshot = {
  total_reps: number;
  is_new_pb: boolean;
};

export type StreakSnapshot = {
  consecutive_days: number;
};

/** Cap distinct-day fetch; streaks longer than this are truncated (documented in set-upload-stats.md). */
export const STREAK_DISTINCT_DAY_LOOKBACK = 400;

function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Walk backward from the latest activity day while UTC days are consecutive. */
export function consecutiveUtcDaysFromSorted(daysNewestFirst: string[]): number {
  if (daysNewestFirst.length === 0) {
    return 0;
  }
  let streak = 1;
  for (let i = 1; i < daysNewestFirst.length; i += 1) {
    const newer = new Date(`${daysNewestFirst[i - 1]}T00:00:00.000Z`);
    const older = new Date(`${daysNewestFirst[i]}T00:00:00.000Z`);
    const diffMs = newer.getTime() - older.getTime();
    const oneDayMs = 86_400_000;
    if (diffMs !== oneDayMs) {
      break;
    }
    streak += 1;
  }
  return streak;
}

export async function loadPersonalBestForSet(
  db: Db,
  playerProfileId: string,
  gameId: string,
  setRecordId: string,
  thisSetRepCount: number,
): Promise<PersonalBestSnapshot> {
  const stats = await db.query<{
    best_all: number;
    best_others: number;
    other_count: number;
  }>(
    `SELECT COALESCE(MAX(sr.rep_count), 0)::int AS best_all,
            COALESCE(MAX(sr.rep_count) FILTER (WHERE sr.id <> $3::uuid), 0)::int AS best_others,
            COUNT(*) FILTER (WHERE sr.id <> $3::uuid)::int AS other_count
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.player_profile_id = $1::uuid AND gs.game_id = $2::uuid`,
    [playerProfileId, gameId, setRecordId],
  );
  const row = stats.rows[0];
  const totalReps = row?.best_all ?? 0;
  const previousBest = row?.best_others ?? 0;
  const otherCount = row?.other_count ?? 0;
  const isNewPb = otherCount === 0 || thisSetRepCount > previousBest;

  return { total_reps: totalReps, is_new_pb: isNewPb };
}

export async function loadActivityStreak(db: Db, playerProfileId: string): Promise<StreakSnapshot> {
  const days = await db.query<{ day: string }>(
    `SELECT DISTINCT (sr.uploaded_at AT TIME ZONE 'UTC')::date::text AS day
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.player_profile_id = $1::uuid
     ORDER BY day DESC
     LIMIT $2`,
    [playerProfileId, STREAK_DISTINCT_DAY_LOOKBACK],
  );
  const dayKeys = days.rows.map((r) => r.day);
  return { consecutive_days: consecutiveUtcDaysFromSorted(dayKeys) };
}

/** For tests that insert rows with explicit timestamps. */
export function utcDayKeyFromDate(date: Date): string {
  return utcDayKey(date);
}