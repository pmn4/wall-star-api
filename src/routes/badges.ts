import type { FastifyInstance } from "fastify";

import { listPlayerEarnedBadges } from "../badges/playerBadgesQuery.js";
import { parseUuid, requireDevicePrincipal } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

export async function registerBadgeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/players/:playerId/badges", async (request, reply) => {
    let principal;
    try {
      principal = await requireDevicePrincipal(request);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const { playerId } = request.params as { playerId: string };
    const parsedPlayerId = parseUuid(playerId);
    if (!parsedPlayerId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "playerId must be a UUID"));
      return;
    }

    if (parsedPlayerId.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
      void reply
        .status(403)
        .send(errorBody(ApiErrorCode.forbidden, "You can only list your own badges"));
      return;
    }

    try {
      const pool = getPool();
      const exists = await pool.query(
        `SELECT 1 FROM player_profiles WHERE id = $1::uuid LIMIT 1`,
        [principal.playerProfileId],
      );
      if (!exists.rowCount) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Player not found"));
        return;
      }

      const badges = await listPlayerEarnedBadges(pool, principal.playerProfileId);
      void reply.send({ badges });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Player badges unavailable"));
    }
  });
}