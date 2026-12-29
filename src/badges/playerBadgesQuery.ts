import type { Pool, PoolClient } from "pg";

import type { EarnedBadgePayload } from "./types.js";

type DbExecutor = Pool | PoolClient;

type BadgeRow = {
  id: string;
  title: string;
  description: string;
  icon_key: string | null;
  earned_at: Date;
  game_id: string | null;
  game_slug: string | null;
  game_client_game_id: string | null;
};

function mapBadgeRow(row: BadgeRow): EarnedBadgePayload {
  const game =
    row.game_id && row.game_slug
      ? {
          id: row.game_id,
          slug: row.game_slug,
          client_game_id: row.game_client_game_id,
        }
      : null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    icon_key: row.icon_key,
    earned_at: row.earned_at.toISOString(),
    game,
  };
}

const PLAYER_BADGES_SQL = `
  SELECT b.id, b.title, b.description, b.icon_key, pb.earned_at,
         g.id::text AS game_id, g.slug AS game_slug, g.client_game_id AS game_client_game_id
  FROM player_badges pb
  JOIN badges b ON b.id = pb.badge_id
  LEFT JOIN LATERAL (
    SELECT gb.game_id FROM game_badges gb WHERE gb.badge_id = b.id ORDER BY gb.game_id LIMIT 1
  ) link ON true
  LEFT JOIN games g ON g.id = link.game_id
  WHERE pb.player_profile_id = $1::uuid
`;

export async function listPlayerEarnedBadges(
  executor: DbExecutor,
  playerProfileId: string,
): Promise<EarnedBadgePayload[]> {
  const result = await executor.query<BadgeRow>(
    `${PLAYER_BADGES_SQL} ORDER BY pb.earned_at ASC, b.id ASC`,
    [playerProfileId],
  );
  return result.rows.map(mapBadgeRow);
}

export async function loadEarnedBadgePayload(
  executor: DbExecutor,
  playerProfileId: string,
  badgeId: string,
): Promise<EarnedBadgePayload | null> {
  const result = await executor.query<BadgeRow>(
    `${PLAYER_BADGES_SQL} AND b.id = $2 ORDER BY pb.earned_at DESC LIMIT 1`,
    [playerProfileId, badgeId],
  );
  const row = result.rows[0];
  return row ? mapBadgeRow(row) : null;
}