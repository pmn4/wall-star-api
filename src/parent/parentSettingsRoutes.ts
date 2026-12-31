import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";

import { householdPassesUnder13PublishGate } from "../../internal/privacy/canPublishForPlayer.js";
import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { clearLobbyStatsCache } from "../bootstrap/gameLobbyStats.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

export type ParentSettingsPatchBody = {
  leaderboard_opt_in?: unknown;
};

type Db = Pool | PoolClient;

async function householdHasUnder13AmongLockedPlayers(
  db: Db,
  lockedPlayerProfileIds: readonly string[],
): Promise<boolean> {
  if (lockedPlayerProfileIds.length === 0) {
    return false;
  }
  const res = await db.query(
    `SELECT 1 FROM player_profiles
     WHERE id = ANY($1::uuid[]) AND is_under_13 = true
     LIMIT 1`,
    [lockedPlayerProfileIds],
  );
  return (res.rowCount ?? 0) > 0;
}

async function loadLeaderboardOptIn(db: Db, householdId: string): Promise<boolean> {
  const res = await db.query<{ leaderboard_opt_in: boolean }>(
    `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid LIMIT 1`,
    [householdId],
  );
  const row = res.rows[0];
  if (!row) {
    return false;
  }
  return row.leaderboard_opt_in;
}

function parseLeaderboardOptInPatchBody(raw: unknown): { leaderboard_opt_in: boolean } | { error: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Request body must be a JSON object" };
  }
  const body = raw as ParentSettingsPatchBody;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "leaderboard_opt_in") {
    return { error: "Request body may only contain leaderboard_opt_in" };
  }
  if (typeof body.leaderboard_opt_in !== "boolean") {
    return { error: "leaderboard_opt_in must be a boolean" };
  }
  return { leaderboard_opt_in: body.leaderboard_opt_in };
}

/**
 * Household leaderboard toggle + per-player show_on_leaderboard (never show_display_name_publicly).
 * Lock order: parent_settings (FOR UPDATE) before player_profiles (FOR SHARE); consent revoke uses the same order.
 * Does not change set_records.published_to_leaderboard.
 */
export async function applyHouseholdLeaderboardOptIn(
  db: Db,
  householdId: string,
  leaderboardOptIn: boolean,
): Promise<boolean> {
  await db.query(
    `INSERT INTO parent_settings (household_id, feed_visible_to_friends, leaderboard_opt_in)
     VALUES ($1::uuid, false, false)
     ON CONFLICT (household_id) DO NOTHING`,
    [householdId],
  );

  const locked = await db.query<{ leaderboard_opt_in: boolean }>(
    `SELECT leaderboard_opt_in FROM parent_settings WHERE household_id = $1::uuid FOR UPDATE`,
    [householdId],
  );
  const settingsRow = locked.rows[0];
  if (!settingsRow) {
    throw new ApiError(ApiErrorCode.notFound, "Household settings not found", 404);
  }

  const lockedPlayers = await db.query<{ id: string }>(
    `SELECT id::text FROM player_profiles WHERE household_id = $1::uuid FOR SHARE`,
    [householdId],
  );
  const lockedPlayerIds = lockedPlayers.rows.map((r) => r.id);

  if (leaderboardOptIn) {
    const hasUnder13 = await householdHasUnder13AmongLockedPlayers(db, lockedPlayerIds);
    if (hasUnder13 && !(await householdPassesUnder13PublishGate(db, householdId))) {
      throw new ApiError(
        ApiErrorCode.parentConsentRequired,
        "Verifiable parental consent is required before opting into the leaderboard",
        403,
      );
    }
  }

  const update = await db.query<{ leaderboard_opt_in: boolean }>(
    `UPDATE parent_settings
     SET leaderboard_opt_in = $2
     WHERE household_id = $1::uuid
     RETURNING leaderboard_opt_in`,
    [householdId, leaderboardOptIn],
  );
  const row = update.rows[0];
  if (!row) {
    throw new ApiError(ApiErrorCode.notFound, "Household settings not found", 404);
  }

  if (lockedPlayerIds.length > 0) {
    await db.query(
      `INSERT INTO player_game_privacy (player_profile_id, show_on_leaderboard)
       SELECT u.id, $1
       FROM unnest($2::uuid[]) AS u(id)
       ON CONFLICT (player_profile_id) DO UPDATE
       SET show_on_leaderboard = EXCLUDED.show_on_leaderboard`,
      [leaderboardOptIn, lockedPlayerIds],
    );
  }

  return row.leaderboard_opt_in;
}

/** Consent revoke: clear household opt-in and per-player leaderboard visibility. */
export async function clearLeaderboardOptInForHousehold(db: Db, householdId: string): Promise<void> {
  await applyHouseholdLeaderboardOptIn(db, householdId, false);
}

/** Consent revoke helper: resolve household from parent account id. */
export async function clearLeaderboardOptInForParentAccount(db: Db, parentAccountId: string): Promise<void> {
  const row = await db.query<{ household_id: string }>(
    `SELECT household_id::text FROM parent_accounts WHERE id = $1::uuid`,
    [parentAccountId],
  );
  const householdId = row.rows[0]?.household_id;
  if (!householdId) {
    return;
  }
  await clearLeaderboardOptInForHousehold(db, householdId);
}

export async function registerParentSettingsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/parent/settings", async (request, reply) => {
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

    const pool = getPool();
    try {
      const leaderboard_opt_in = await loadLeaderboardOptIn(pool, principal.householdId);
      void reply.send({ leaderboard_opt_in });
    } catch (err) {
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    }
  });

  app.patch("/v1/parent/settings", async (request, reply) => {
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

    const parsed = parseLeaderboardOptInPatchBody(request.body);
    if ("error" in parsed) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, parsed.error));
      return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const leaderboard_opt_in = await applyHouseholdLeaderboardOptIn(
        client,
        principal.householdId,
        parsed.leaderboard_opt_in,
      );
      await client.query("COMMIT");
      clearLobbyStatsCache();
      void reply.send({ leaderboard_opt_in });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err instanceof ApiError) {
        void reply.status(err.statusCode).send(errorBody(err.code, err.message));
        return;
      }
      throw err;
    } finally {
      client.release();
    }
  });
}
