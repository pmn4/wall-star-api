import { getPool } from "../db.js";

import { recentRequestErrors } from "./requestLog.js";

export type TimeBucket = {
  bucket: string;
  count: number;
};

export type AdminChartsOverview = {
  setsDaily: TimeBucket[];
  setsHourly: TimeBucket[];
  playerSignupsDaily: TimeBucket[];
  gameSessionsDaily: TimeBucket[];
  communityJoinsDaily: TimeBucket[];
  idempotencyErrorsDaily: TimeBucket[];
  inviteUseTotal: number;
  dynoErrorsHourly: Array<{
    bucket: string;
    count: number;
  }>;
};

async function bucketQuery(
  sql: string,
  limit: number,
): Promise<TimeBucket[]> {
  const pool = getPool();
  const result = await pool.query<{ bucket: string; count: string }>(sql, [limit]);
  return result.rows.map((row) => ({
    bucket: row.bucket,
    count: Number(row.count),
  }));
}

/** Aggregated chart series for the admin dashboard — not realtime, Postgres + dyno log. */
export async function fetchAdminChartsOverview(): Promise<AdminChartsOverview> {
  const pool = getPool();
  const inviteUse = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(use_count), 0)::text AS total FROM invites`,
  );

  const setsDaily = await bucketQuery(
    `SELECT to_char(date_trunc('day', uploaded_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM set_records
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    14,
  );

  const setsHourly = await bucketQuery(
    `SELECT to_char(date_trunc('hour', uploaded_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00') AS bucket,
            COUNT(*)::text AS count
     FROM set_records
     WHERE uploaded_at >= now() - interval '48 hours'
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    48,
  );

  const playerSignupsDaily = await bucketQuery(
    `SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM player_profiles
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    14,
  );

  const gameSessionsDaily = await bucketQuery(
    `SELECT to_char(date_trunc('day', started_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM game_sessions
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    14,
  );

  const communityJoinsDaily = await bucketQuery(
    `SELECT to_char(date_trunc('day', joined_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM community_memberships
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    14,
  );

  const idempotencyErrorsDaily = await bucketQuery(
    `SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM idempotency_keys
     WHERE response_status >= 400
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT $1`,
    14,
  );

  const dynoErrors = recentRequestErrors(200).filter((e) => e.statusCode >= 400);
  const hourlyMap = new Map<string, number>();
  for (const entry of dynoErrors) {
    const hour = entry.at.slice(0, 13) + ":00";
    hourlyMap.set(hour, (hourlyMap.get(hour) ?? 0) + 1);
  }
  const dynoErrorsHourly = [...hourlyMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-24)
    .map(([bucket, count]) => ({ bucket, count }));

  return {
    setsDaily,
    setsHourly,
    playerSignupsDaily,
    gameSessionsDaily,
    communityJoinsDaily,
    idempotencyErrorsDaily,
    inviteUseTotal: Number(inviteUse.rows[0]?.total ?? 0),
    dynoErrorsHourly,
  };
}