import type { Pool } from "pg";

import { resolveLeaderboardDisplayName } from "../games/leaderboardAlias.js";

/** Reference seed game used for household picker aliases (Beat the Clock). */
export const PICKER_ALIAS_GAME_ID = "d4444444-4444-4444-8444-444444444444";

export async function loadPickerAliasesForPlayers(
  pool: Pool,
  playerIds: string[],
): Promise<Map<string, string>> {
  if (playerIds.length === 0) {
    return new Map();
  }
  const aliasRows = await pool.query<{
    player_profile_id: string;
    display_name: string;
    source: string;
  }>(
    `SELECT player_profile_id::text, display_name, source::text
     FROM player_game_leaderboard_names
     WHERE game_id = $1::uuid AND player_profile_id = ANY($2::uuid[])`,
    [PICKER_ALIAS_GAME_ID, playerIds],
  );
  const storedByPlayer = new Map<string, { display_name: string; source: string }>();
  for (const row of aliasRows.rows) {
    storedByPlayer.set(row.player_profile_id, {
      display_name: row.display_name,
      source: row.source,
    });
  }

  const result = new Map<string, string>();
  for (const playerId of playerIds) {
    const stored = storedByPlayer.get(playerId);
    result.set(
      playerId,
      resolveLeaderboardDisplayName(
        playerId,
        PICKER_ALIAS_GAME_ID,
        stored?.display_name,
        stored?.source,
      ),
    );
  }
  return result;
}
