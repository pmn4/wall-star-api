import type { FastifyInstance } from "fastify";

import { resolveLeaderboardDisplayName } from "../games/leaderboardDisplayName.js";
import {
  LEADERBOARD_DEFAULT_LIMIT,
  LEADERBOARD_MAX_LIMIT,
  parseLeaderboardPagination,
} from "../games/leaderboardPagination.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";

type GameDetailRow = {
  id: string;
  slug: string;
  client_game_id: string | null;
  title: string;
  description: string | null;
  routine_id: string | null;
  routine_slug: string | null;
  routine_title: string | null;
};

export async function registerGameRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/games/:gameId", async (request, reply) => {
    const { gameId } = request.params as { gameId: string };
    try {
      const pool = getPool();
      const resolved = await resolveGameRef(gameId);
      if (!resolved || !resolved.published) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Game not found"));
        return;
      }

      const gameResult = await pool.query<GameDetailRow>(
        `SELECT g.id::text, g.slug, g.client_game_id, g.title, g.description, g.routine_id::text,
                r.slug AS routine_slug, r.title AS routine_title
         FROM games g
         LEFT JOIN routines r ON r.id = g.routine_id
         WHERE g.id = $1::uuid`,
        [resolved.id],
      );
      const game = gameResult.rows[0];
      if (!game) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Game not found"));
        return;
      }

      const badges = await pool.query<{ id: string; title: string; description: string; icon_key: string | null }>(
        `SELECT b.id, b.title, b.description, b.icon_key
         FROM game_badges gb
         JOIN badges b ON b.id = gb.badge_id
         WHERE gb.game_id = $1::uuid
         ORDER BY b.id`,
        [resolved.id],
      );

      void reply.send({
        game: {
          id: game.id,
          slug: game.slug,
          client_game_id: game.client_game_id,
          title: game.title,
          description: game.description,
          routine_id: game.routine_id,
          routine: game.routine_id
            ? { id: game.routine_id, slug: game.routine_slug, title: game.routine_title }
            : null,
          badges: badges.rows,
        },
      });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Game detail unavailable"));
    }
  });

  app.get("/v1/games/:gameId/leaderboard", async (request, reply) => {
    const { gameId } = request.params as { gameId: string };
    const paginationResult = parseLeaderboardPagination(request.query as Record<string, unknown>);
    if (!paginationResult.ok) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, paginationResult.message));
      return;
    }
    const { limit, offset } = paginationResult.value;

    try {
      const pool = getPool();
      const resolved = await resolveGameRef(gameId);
      if (!resolved || !resolved.published) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Game not found"));
        return;
      }

      const countResult = await pool.query<{ total: string }>(
        `WITH player_best AS (
           SELECT DISTINCT ON (gs.player_profile_id)
                  gs.player_profile_id
           FROM set_records sr
           JOIN game_sessions gs ON gs.id = sr.game_session_id
           WHERE gs.game_id = $1::uuid
             AND sr.published_to_leaderboard = true
           ORDER BY gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC
         )
         SELECT COUNT(*)::text AS total FROM player_best`,
        [resolved.id],
      );
      const total = Number(countResult.rows[0]?.total ?? "0");

      const rows = await pool.query<{
        player_profile_id: string;
        best_total_reps: number;
        achieved_at: Date;
        stored_display_name: string | null;
        rank: string;
      }>(
        `WITH player_best AS (
           SELECT DISTINCT ON (gs.player_profile_id)
                  gs.player_profile_id,
                  sr.rep_count AS best_total_reps,
                  sr.uploaded_at AS achieved_at
           FROM set_records sr
           JOIN game_sessions gs ON gs.id = sr.game_session_id
           WHERE gs.game_id = $1::uuid
             AND sr.published_to_leaderboard = true
           ORDER BY gs.player_profile_id, sr.rep_count DESC, sr.uploaded_at ASC, sr.id ASC
         ),
         ranked AS (
           SELECT
             pb.player_profile_id,
             pb.best_total_reps,
             pb.achieved_at,
             pgl.display_name AS stored_display_name,
             ROW_NUMBER() OVER (
               ORDER BY pb.best_total_reps DESC, pb.achieved_at ASC, pb.player_profile_id ASC
             ) AS rank
           FROM player_best pb
           LEFT JOIN player_game_leaderboard_names pgl
             ON pgl.player_profile_id = pb.player_profile_id
            AND pgl.game_id = $1::uuid
         )
         SELECT
           player_profile_id::text,
           best_total_reps,
           achieved_at,
           stored_display_name,
           rank::text
         FROM ranked
         ORDER BY rank ASC
         LIMIT $2 OFFSET $3`,
        [resolved.id, limit, offset],
      );

      const entries = rows.rows.map((row) => ({
        rank: Number(row.rank),
        leaderboard_display_name: resolveLeaderboardDisplayName(
          row.player_profile_id,
          row.stored_display_name,
        ),
        best_total_reps: row.best_total_reps,
      }));

      void reply.send({
        game_id: resolved.id,
        ranking: {
          metric: "best_total_reps",
          tiebreak: ["earlier_achieved_at", "player_profile_id_asc"],
        },
        pagination: {
          limit,
          offset,
          total,
          default_limit: LEADERBOARD_DEFAULT_LIMIT,
          max_limit: LEADERBOARD_MAX_LIMIT,
        },
        entries,
      });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Leaderboard unavailable"));
    }
  });
}