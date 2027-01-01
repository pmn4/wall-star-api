import type { Pool } from "pg";

import { loadLobbyStatsByGameId } from "./gameLobbyStats.js";

export type RoutinePhaseRow = {
  id: string;
  phase_index: number;
  title: string;
  duration_seconds: number;
  cue_text: string | null;
};

export type RoutineCatalogRow = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  published: boolean;
  phases: RoutinePhaseRow[];
};

export type GameLeaderRow = {
  leaderboard_display_name: string;
  rep_count: number;
};

export type GamePlayMode = "grinder" | "locked_in";

export type GameCatalogRow = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  routine_id: string | null;
  published: boolean;
  client_game_id: string | null;
  mode: GamePlayMode;
  participant_count: number;
  current_leader: GameLeaderRow | null;
  routine: RoutineCatalogRow | null;
};

type GameRow = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  routine_id: string | null;
  published: boolean;
  client_game_id: string | null;
  mode: GamePlayMode;
};

async function loadRoutines(pool: Pool): Promise<Map<string, RoutineCatalogRow>> {
  const routines = await pool.query<{
    id: string;
    slug: string;
    title: string;
    description: string | null;
    published: boolean;
    phases: RoutinePhaseRow[];
  }>(
    `SELECT r.id::text, r.slug, r.title, r.description, r.published,
            COALESCE(
              json_agg(
                json_build_object(
                  'id', rp.id::text,
                  'phase_index', rp.phase_index,
                  'title', rp.title,
                  'duration_seconds', rp.duration_seconds,
                  'cue_text', rp.cue_text
                ) ORDER BY rp.phase_index
              ) FILTER (WHERE rp.id IS NOT NULL),
              '[]'
            ) AS phases
     FROM routines r
     LEFT JOIN routine_phases rp ON rp.routine_id = r.id
     WHERE r.published = true AND r.owner_player_profile_id IS NULL
     GROUP BY r.id
     ORDER BY r.title`,
  );

  const byId = new Map<string, RoutineCatalogRow>();
  for (const row of routines.rows) {
    byId.set(row.id, row);
  }
  return byId;
}

/** Published-set stats and game rows for GET /v1/bootstrap. */
export async function loadBootstrapGames(pool: Pool): Promise<GameCatalogRow[]> {
  const [routinesById, lobbyByGameId] = await Promise.all([
    loadRoutines(pool),
    loadLobbyStatsByGameId(pool),
  ]);

  const games = await pool.query<GameRow>(
    `SELECT g.id::text, g.slug, g.title, g.description, g.routine_id::text, g.published, g.client_game_id, g.mode
     FROM games g
     WHERE g.published = true
     ORDER BY g.title`,
  );

  return games.rows.map((row) => {
    const lobby = lobbyByGameId.get(row.id) ?? {
      participant_count: 0,
      current_leader: null,
    };
    const routine = row.routine_id ? routinesById.get(row.routine_id) ?? null : null;

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      routine_id: row.routine_id,
      published: row.published,
      client_game_id: row.client_game_id ?? row.slug,
      mode: row.mode,
      participant_count: lobby.participant_count,
      current_leader: lobby.current_leader,
      routine,
    };
  });
}

export async function loadBootstrapRoutines(pool: Pool): Promise<RoutineCatalogRow[]> {
  const map = await loadRoutines(pool);
  return [...map.values()].sort((a, b) => a.title.localeCompare(b.title));
}
