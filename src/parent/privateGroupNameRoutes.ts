import type { FastifyInstance } from "fastify";

import {
  clearPrivateGroupNamesForHousehold,
  loadPrivateGroupNameFieldsForPlayers,
  loadPublishGateByPlayer,
  PRIVATE_GROUP_NAME_SOURCE_PARENT,
  privateGroupNameWouldShow,
} from "../../internal/privacy/privateGroupDisplayName.js";
import { parseUuid } from "../auth/deviceToken.js";
import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { validatePrivateGroupName } from "../../internal/privacy/validatePrivateGroupName.js";
import { clearLobbyStatsCache } from "../bootstrap/gameLobbyStats.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

export type PrivateGroupNamePatchBody = {
  private_group_name?: unknown;
  private_group_name_visible?: unknown;
};

async function loadHouseholdPlayerOr404(
  householdId: string,
  playerProfileId: string,
): Promise<{ id: string }> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `SELECT id::text FROM player_profiles
     WHERE id = $1::uuid AND household_id = $2::uuid
     LIMIT 1`,
    [playerProfileId, householdId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new ApiError(ApiErrorCode.notFound, "Player not found", 404);
  }
  return row;
}

/**
 * Communities where an authenticated member would see this player's parent-set name:
 * active membership, visibility on, parent-sourced name, and under-13 consent gate passes.
 */
export async function listPrivateGroupsWhereNameShows(
  pool: import("pg").Pool,
  playerProfileId: string,
): Promise<{ community_id: string; display_name: string }[]> {
  const fields = (await loadPrivateGroupNameFieldsForPlayers(pool, [playerProfileId])).get(
    playerProfileId,
  );
  if (!privateGroupNameWouldShow(fields)) {
    return [];
  }
  const consentPasses = (await loadPublishGateByPlayer(pool, [playerProfileId])).get(playerProfileId);
  if (!consentPasses) {
    return [];
  }

  const res = await pool.query<{ community_id: string; display_name: string }>(
    `SELECT c.id::text AS community_id, c.name AS display_name
     FROM community_memberships cm
     JOIN communities c ON c.id = cm.community_id
     WHERE cm.player_profile_id = $1::uuid
       AND cm.left_at IS NULL
       AND c.deleted_at IS NULL
     ORDER BY c.name ASC`,
    [playerProfileId],
  );
  return res.rows;
}

export async function registerPrivateGroupNameRoutes(app: FastifyInstance): Promise<void> {
  app.patch("/v1/parent/players/:playerProfileId/private-group-name", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const playerProfileId = parseUuid((request.params as { playerProfileId: string }).playerProfileId);
    if (!playerProfileId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "playerProfileId must be a UUID"));
      return;
    }

    try {
      await loadHouseholdPlayerOr404(principal.householdId, playerProfileId);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const raw = request.body;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
      return;
    }
    const body = raw as PrivateGroupNamePatchBody;

    if (body.private_group_name_visible === undefined) {
      void reply
        .status(400)
        .send(errorBody(ApiErrorCode.validation, "private_group_name_visible is required"));
      return;
    }
    if (typeof body.private_group_name_visible !== "boolean") {
      void reply
        .status(400)
        .send(errorBody(ApiErrorCode.validation, "private_group_name_visible must be a boolean"));
      return;
    }

    const pool = getPool();

    if (body.private_group_name_visible === false) {
      await pool.query(
        `UPDATE player_profiles
         SET private_group_name_visible = false,
             private_group_name = NULL,
             private_group_name_source = NULL
         WHERE id = $1::uuid`,
        [playerProfileId],
      );
      clearLobbyStatsCache();
      void reply.send({
        player_profile_id: playerProfileId,
        private_group_name_visible: false,
        private_group_name: null,
        private_group_name_source: null,
      });
      return;
    }

    let nameToStore: string | null = null;
    if (body.private_group_name !== undefined && body.private_group_name !== null) {
      const validated = validatePrivateGroupName(body.private_group_name);
      if (!validated.ok) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, validated.message));
        return;
      }
      nameToStore = validated.normalized;
    } else {
      const existing = await pool.query<{
        private_group_name: string | null;
      }>(
        `SELECT private_group_name FROM player_profiles WHERE id = $1::uuid`,
        [playerProfileId],
      );
      nameToStore = existing.rows[0]?.private_group_name?.trim() ?? null;
    }

    if (!nameToStore) {
      void reply.status(422).send(
        errorBody(
          ApiErrorCode.validation,
          "private_group_name is required when private_group_name_visible is true",
        ),
      );
      return;
    }

    await pool.query(
      `UPDATE player_profiles
       SET private_group_name_visible = true,
           private_group_name = $2,
           private_group_name_source = $3
       WHERE id = $1::uuid`,
      [playerProfileId, nameToStore, PRIVATE_GROUP_NAME_SOURCE_PARENT],
    );
    clearLobbyStatsCache();
    void reply.send({
      player_profile_id: playerProfileId,
      private_group_name_visible: true,
      private_group_name: nameToStore,
      private_group_name_source: PRIVATE_GROUP_NAME_SOURCE_PARENT,
    });
  });

  app.get("/v1/parent/players/:playerProfileId/private-groups", async (request, reply) => {
    let principal;
    try {
      principal = await requireParentPrincipal(request, reply);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const playerProfileId = parseUuid((request.params as { playerProfileId: string }).playerProfileId);
    if (!playerProfileId) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "playerProfileId must be a UUID"));
      return;
    }

    try {
      await loadHouseholdPlayerOr404(principal.householdId, playerProfileId);
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }

    const pool = getPool();
    const groups = await listPrivateGroupsWhereNameShows(pool, playerProfileId);
    void reply.send({
      player_profile_id: playerProfileId,
      private_groups: groups.map((g) => ({
        community_id: g.community_id,
        display_name: g.display_name,
      })),
    });
  });
}

/** Used by consent revoke: wipe names for every player in the parent account's household. */
export async function clearPrivateGroupNamesForParentAccount(
  pool: import("pg").Pool | import("pg").PoolClient,
  parentAccountId: string,
): Promise<void> {
  const row = await pool.query<{ household_id: string }>(
    `SELECT household_id::text FROM parent_accounts WHERE id = $1::uuid`,
    [parentAccountId],
  );
  const householdId = row.rows[0]?.household_id;
  if (!householdId) {
    return;
  }
  await clearPrivateGroupNamesForHousehold(pool, householdId);
}
