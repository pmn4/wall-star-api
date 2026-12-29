import type { PoolClient } from "pg";

import { resolveGameRef } from "../games/resolveGame.js";
import { generateInviteCode } from "./generateInviteCode.js";
import { loadInviteById } from "./inviteShared.js";

export type CreateInviteInput = {
  householdId: string;
  createdByPlayerProfileId: string;
  gameIdRef: string;
  communityId: string | null;
  maxUses: number | null;
  expiresAt: Date | null;
};

export async function insertInvite(client: PoolClient, input: CreateInviteInput) {
  const game = await resolveGameRef(input.gameIdRef);
  if (!game?.published) {
    return { error: "unknown_game" as const };
  }
  let communityId = input.communityId;
  if (!communityId) {
    const pick = await client.query<{ community_id: string }>(
      `SELECT community_id::text FROM community_games
       WHERE game_id = $1::uuid
       ORDER BY community_id
       LIMIT 1`,
      [game.id],
    );
    communityId = pick.rows[0]?.community_id ?? null;
  } else {
    const linked = await client.query<{ ok: string }>(
      `SELECT 1::text AS ok FROM community_games
       WHERE community_id = $1::uuid AND game_id = $2::uuid
       LIMIT 1`,
      [communityId, game.id],
    );
    if (!linked.rowCount) {
      return { error: "community_game_mismatch" as const };
    }
  }

  for (let attempt = 0; attempt < 12; attempt++) {
    const code = generateInviteCode();
    try {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO invites (
           code, household_id, community_id, max_uses, expires_at, created_by_player_profile_id
         ) VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6::uuid)
         RETURNING id::text`,
        [
          code,
          input.householdId,
          communityId,
          input.maxUses,
          input.expiresAt,
          input.createdByPlayerProfileId,
        ],
      );
      const id = inserted.rows[0]?.id;
      if (!id) {
        return { error: "insert_failed" as const };
      }
      const row = await loadInviteById(client, id);
      if (!row) {
        return { error: "insert_failed" as const };
      }
      return { row };
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        continue;
      }
      throw err;
    }
  }
  return { error: "code_collision" as const };
}