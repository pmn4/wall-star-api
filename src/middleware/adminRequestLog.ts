import type { FastifyInstance } from "fastify";

import { recordRequest } from "../admin/requestLog.js";

/** Capture slow paths and error responses for the admin dashboard ring buffer. */
export async function registerAdminRequestLog(app: FastifyInstance): Promise<void> {
  app.addHook("onResponse", async (request, reply) => {
    const path = request.routeOptions.url ?? request.url.split("?")[0];
    if (path.startsWith("/admin")) {
      return;
    }
    const statusCode = reply.statusCode;
    if (statusCode < 400) {
      return;
    }
    const start = (request as { startTime?: bigint }).startTime;
    let durationMs = 0;
    if (start !== undefined) {
      durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
    }
    recordRequest({
      at: new Date().toISOString(),
      method: request.method,
      path,
      statusCode,
      durationMs,
    });
  });

  app.addHook("onRequest", async (request) => {
    (request as { startTime?: bigint }).startTime = process.hrtime.bigint();
  });
}