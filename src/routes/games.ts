import type { FastifyInstance } from "fastify";

import {
  LEADERBOARD_DEFAULT_LIMIT,
  LEADERBOARD_MAX_LIMIT,
  LEADERBOARD_MAX_OFFSET,
  parseLeaderboardPagination,
} from "../games/leaderboardPagination.js";
import { rankPublishedLeaderboard } from "../games/leaderboardQuery.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";
import { publicReadRateLimit } from "../middleware/publicRateLimit.js";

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
  app.get("/v1/games/:gameId", { config: { rateLimit: publicReadRateLimit() } }, async (request, reply) => {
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

  app.get(
    "/v1/games/:gameId/leaderboard",
    { config: { rateLimit: publicReadRateLimit() } },
    async (request, reply) => {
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

      const { entries, total } = await rankPublishedLeaderboard(pool, resolved.id, { limit, offset });

      void reply.send({
        game_id: resolved.id,
        ranking: {
          metric: "best_total_reps",
          tiebreak: ["earlier_achieved_at", "player_profile_id_asc"],
          requires_leaderboard_opt_in: true,
        },
        pagination: {
          limit,
          offset,
          total,
          default_limit: LEADERBOARD_DEFAULT_LIMIT,
          max_limit: LEADERBOARD_MAX_LIMIT,
          max_offset: LEADERBOARD_MAX_OFFSET,
        },
        entries: entries.map((row) => ({
          rank: row.rank,
          leaderboard_display_name: row.leaderboard_display_name,
          best_total_reps: row.best_total_reps,
        })),
      });
    } catch (err) {
      const logged =
        err instanceof Error
          ? { errName: err.name, errMessage: err.message, errCode: (err as { code?: string }).code }
          : { errName: "Error", errMessage: String(err), errCode: undefined };
      request.log.error(logged, "leaderboard ranking failed");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Leaderboard unavailable"));
    }
  },
  );
}
