import type { FastifyInstance } from "fastify";

import { loadBootstrapGames, loadBootstrapRoutines } from "../bootstrap/loadCatalog.js";
import { getPool } from "../db.js";
import { errorBody, ApiErrorCode } from "../errors.js";
import { publicReadRateLimit } from "../middleware/publicRateLimit.js";

export async function registerBootstrapRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/bootstrap", { config: { rateLimit: publicReadRateLimit() } }, async (_request, reply) => {
    const pool = getPool();
    try {
      const [games, routines, taunts, badges, communities] = await Promise.all([
        loadBootstrapGames(pool),
        loadBootstrapRoutines(pool),
        pool.query(
          `SELECT id, label, audio_asset_key, min_age_years, parent_allowlist_default
           FROM taunt_catalog ORDER BY id`,
        ),
        pool.query(`SELECT id, title, description, icon_key FROM badges ORDER BY id`),
        pool.query(
          `SELECT id, slug, name FROM communities WHERE visibility = 'public' AND deleted_at IS NULL ORDER BY name`,
        ),
      ]);

      void reply.send({
        server_time: new Date().toISOString(),
        catalog: {
          games,
          routines,
          taunts: taunts.rows,
          badges: badges.rows,
          communities: communities.rows,
        },
        feature_flags: {
          sign_in_with_apple: false,
          email_magic_link: false,
          set_upload_multipart: false,
        },
      });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Bootstrap unavailable"));
    }
  });
}
