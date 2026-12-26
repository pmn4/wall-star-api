import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { fetchAdminChartsOverview } from "./charts.js";
import { checkDatabase } from "../db.js";
import {
  getCommunityById,
  getGameActivity,
  getGameById,
  getInviteActivity,
  getInviteById,
  getPlayerById,
  getSetById,
  listAuditLogs,
  listCommunities,
  listDevices,
  listGames,
  listInvites,
  listPlayers,
  listSets,
} from "./resources.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RequireAdmin = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

async function requireDb(reply: FastifyReply): Promise<boolean> {
  try {
    if (await checkDatabase()) {
      return true;
    }
  } catch {
    // fall through
  }
  await reply.status(503).send({ error: "database_unavailable" });
  return false;
}

function parseIdParam(request: FastifyRequest): string | null {
  const params = request.params as { id?: string };
  const id = params.id?.trim() ?? "";
  return UUID_RE.test(id) ? id : null;
}

/** Read-only JSON under /admin/api — same shapes for future creator tooling. */
export function registerAdminApiRoutes(
  app: FastifyInstance,
  requireAdmin: RequireAdmin,
): void {
  const guarded = { preHandler: requireAdmin };

  app.get("/admin/api/charts/overview", guarded, async (_request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await fetchAdminChartsOverview());
  });

  app.get("/admin/api/games", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listGames(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/games/:id", guarded, async (request, reply) => {
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    if (!(await requireDb(reply))) {
      return;
    }
    const game = await getGameById(id);
    if (!game) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(game);
  });

  app.get("/admin/api/games/:id/activity", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const activity = await getGameActivity(id);
    if (!activity) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(activity);
  });

  app.get("/admin/api/communities", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listCommunities(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/communities/:id", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const community = await getCommunityById(id);
    if (!community) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(community);
  });

  app.get("/admin/api/invites", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listInvites(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/invites/:id", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const invite = await getInviteById(id);
    if (!invite) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(invite);
  });

  app.get("/admin/api/invites/:id/activity", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const activity = await getInviteActivity(id);
    if (!activity) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(activity);
  });

  app.get("/admin/api/sets", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listSets(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/sets/:id", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const setRecord = await getSetById(id);
    if (!setRecord) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(setRecord);
  });

  app.get("/admin/api/players", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listPlayers(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/players/:id", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    const id = parseIdParam(request);
    if (!id) {
      void reply.status(400).send({ error: "invalid_id" });
      return;
    }
    const player = await getPlayerById(id);
    if (!player) {
      void reply.status(404).send({ error: "not_found" });
      return;
    }
    void reply.send(player);
  });

  app.get("/admin/api/devices", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listDevices(request.query as Record<string, unknown>));
  });

  app.get("/admin/api/audit-logs", guarded, async (request, reply) => {
    if (!(await requireDb(reply))) {
      return;
    }
    void reply.send(await listAuditLogs(request.query as Record<string, unknown>));
  });
}