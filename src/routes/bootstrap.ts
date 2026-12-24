import type { FastifyInstance } from "fastify";

import { getPool } from "../db.js";
import { errorBody, ApiErrorCode } from "../errors.js";

export async function registerBootstrapRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/bootstrap", async (_request, reply) => {
    const pool = getPool();
    try {
    const [games, routines, taunts, badges, communities] = await Promise.all([
      pool.query(
        `SELECT id, slug, title, description, routine_id, published
         FROM games WHERE published = true ORDER BY title`,
      ),
      pool.query(
        `SELECT r.id, r.slug, r.title, r.description, r.published,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'id', rp.id,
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
         WHERE r.published = true
         GROUP BY r.id
         ORDER BY r.title`,
      ),
      pool.query(
        `SELECT id, label, audio_asset_key, min_age_years, parent_allowlist_default
         FROM taunt_catalog ORDER BY id`,
      ),
      pool.query(`SELECT id, title, description, icon_key FROM badges ORDER BY id`),
      pool.query(`SELECT id, slug, name FROM communities ORDER BY name`),
    ]);

    void reply.send({
      server_time: new Date().toISOString(),
      catalog: {
        games: games.rows,
        routines: routines.rows,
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