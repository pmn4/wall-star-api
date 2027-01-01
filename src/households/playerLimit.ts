import { getPool } from "../db.js";

const DEFAULT_MAX = 8;

export function householdPlayerLimitMax(): number {
  const raw = process.env.HOUSEHOLD_PLAYER_LIMIT_MAX;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_MAX;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) {
    return DEFAULT_MAX;
  }
  return Math.floor(n);
}

export async function countHouseholdPlayers(householdId: string): Promise<number> {
  const pool = getPool();
  const res = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM player_profiles WHERE household_id = $1::uuid`,
    [householdId],
  );
  return Number(res.rows[0]?.count ?? "0");
}
