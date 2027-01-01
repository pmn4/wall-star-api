import type { FastifyInstance } from "fastify";

import { parseUuid, requireDevicePrincipal, resolveOptionalDevicePrincipal } from "../auth/deviceToken.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import {
  buildPlayerRoutineDetail,
  buildSystemRoutineDetail,
  listPlayerRoutinesForApi,
  listSystemRoutinesForApi,
} from "../routines/loadRoutineResponse.js";
import { parseRoutineWriteBody } from "../routines/parseRoutineBody.js";
import { parseRunBody } from "../routines/parseRunBody.js";
import { loadRoutineBests } from "../routines/personalBests.js";
import {
  deletePlayerRoutine,
  insertPlayerRoutine,
  replacePlayerRoutine,
} from "../routines/persistRoutine.js";
import { recordRoutineRun } from "../routines/recordRun.js";
import {
  canViewRoutine,
  isPlayerOwned,
  loadRoutineAccessRow,
} from "../routines/routineAccess.js";

async function resolveRoutineIdParam(raw: string): Promise<string | null> {
  return parseUuid(raw);
}

export async function registerRoutineRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/routines", async (request, reply) => {
    try {
      const viewer = await resolveOptionalDevicePrincipal(request);
      const pool = getPool();
      const system = await listSystemRoutinesForApi(pool);
      const mine = viewer ? await listPlayerRoutinesForApi(pool, viewer.playerProfileId) : [];
      void reply.send({ routines: [...system, ...mine] });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routines unavailable"));
    }
  });

  app.get("/v1/routines/:routineId", async (request, reply) => {
    const { routineId: rawId } = request.params as { routineId: string };
    const routineId = await resolveRoutineIdParam(rawId);
    if (!routineId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
      return;
    }
    try {
      const viewer = await resolveOptionalDevicePrincipal(request);
      const pool = getPool();
      const row = await loadRoutineAccessRow(pool, routineId);
      if (!row || !canViewRoutine(row, viewer?.playerProfileId ?? null)) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      if (isPlayerOwned(row)) {
        const titleRes = await pool.query<{ title: string }>(
          `SELECT title FROM routines WHERE id = $1::uuid`,
          [routineId],
        );
        const name = titleRes.rows[0]?.title ?? "";
        const routine = await buildPlayerRoutineDetail(pool, routineId, name);
        void reply.send({ routine });
        return;
      }
      const meta = await pool.query<{ title: string; slug: string }>(
        `SELECT title, slug FROM routines WHERE id = $1::uuid`,
        [routineId],
      );
      const m = meta.rows[0];
      if (!m) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      const routine = await buildSystemRoutineDetail(pool, routineId, m.title, m.slug);
      void reply.send({ routine });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine unavailable"));
    }
  });

  app.post("/v1/routines", async (request, reply) => {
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
    try {
      const body = parseRoutineWriteBody(request.body);
      const pool = getPool();
      const inserted = await insertPlayerRoutine(pool, principal.playerProfileId, body);
      const routine = await buildPlayerRoutineDetail(pool, inserted.id, body.name);
      void reply.status(201).send({ routine });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      request.log.error({ err }, "create routine failed");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine create unavailable"));
    }
  });

  app.put("/v1/routines/:routineId", async (request, reply) => {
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
    const { routineId: rawId } = request.params as { routineId: string };
    const routineId = await resolveRoutineIdParam(rawId);
    if (!routineId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
      return;
    }
    try {
      const pool = getPool();
      const row = await loadRoutineAccessRow(pool, routineId);
      if (!row || !isPlayerOwned(row) || row.owner_player_profile_id?.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      const body = parseRoutineWriteBody(request.body);
      await replacePlayerRoutine(pool, routineId, body);
      const routine = await buildPlayerRoutineDetail(pool, routineId, body.name);
      void reply.send({ routine });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      request.log.error({ err }, "update routine failed");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine update unavailable"));
    }
  });

  app.delete("/v1/routines/:routineId", async (request, reply) => {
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
    const { routineId: rawId } = request.params as { routineId: string };
    const routineId = await resolveRoutineIdParam(rawId);
    if (!routineId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
      return;
    }
    try {
      const pool = getPool();
      const row = await loadRoutineAccessRow(pool, routineId);
      if (!row || !isPlayerOwned(row) || row.owner_player_profile_id?.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      await deletePlayerRoutine(pool, routineId);
      void reply.status(204).send();
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine delete unavailable"));
    }
  });

  app.post("/v1/routines/:routineId/runs", async (request, reply) => {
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
    const { routineId: rawId } = request.params as { routineId: string };
    const routineId = await resolveRoutineIdParam(rawId);
    if (!routineId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
      return;
    }
    try {
      const pool = getPool();
      const row = await loadRoutineAccessRow(pool, routineId);
      if (!row || !canViewRoutine(row, principal.playerProfileId)) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      if (!isPlayerOwned(row) && row.owner_player_profile_id === null) {
        // System catalog routines use phases only — no routine_sets to record against.
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Routine has no recordable sets"));
        return;
      }
      const body = parseRunBody(request.body);
      const payload = await recordRoutineRun(pool, routineId, principal.playerProfileId, body);
      void reply.status(payload.idempotent ? 200 : 201).send({
        run_id: payload.run_id,
        new_bests: payload.new_bests,
        idempotent: payload.idempotent,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      request.log.error({ err }, "record routine run failed");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine run unavailable"));
    }
  });

  app.get("/v1/routines/:routineId/bests", async (request, reply) => {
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
    const { routineId: rawId } = request.params as { routineId: string };
    const routineId = await resolveRoutineIdParam(rawId);
    if (!routineId) {
      void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
      return;
    }
    try {
      const pool = getPool();
      const row = await loadRoutineAccessRow(pool, routineId);
      if (!row || !isPlayerOwned(row) || row.owner_player_profile_id?.toLowerCase() !== principal.playerProfileId.toLowerCase()) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Routine not found"));
        return;
      }
      const bests = await loadRoutineBests(pool, routineId, principal.playerProfileId);
      void reply.send(bests);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Routine bests unavailable"));
    }
  });
}
