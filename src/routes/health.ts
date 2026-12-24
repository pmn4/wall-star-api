import type { FastifyInstance } from "fastify";

import { checkDatabase } from "../db.js";

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async (_request, reply) => {
    let db = false;
    try {
      db = await checkDatabase();
    } catch {
      db = false;
    }
    const status = db ? "ok" : "degraded";
    void reply.status(db ? 200 : 503).send({
      status,
      checks: { database: db },
    });
  });
}