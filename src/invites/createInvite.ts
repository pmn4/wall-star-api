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

export type InsertInviteResult =
  | { row: NonNullable<Awaited<ReturnType<typeof loadInviteById>>> }
  | { error: "unknown_game" | "community_game_mismatch" | "insert_failed" | "code_collision" };

export type ResolveInviteCommunityResult =
  | { communityId: string | null; gameId: string }
  | { error: "unknown_game" | "community_game_mismatch" };

/**
 * Resolve which community (if any) an invite will target.
 * When `communityId` is omitted, the first linked community for the game is used;
 * when the game has no `community_games` rows, the invite is household-scoped (`null`).
 */
export async function resolveInviteTargetCommunityId(
  client: PoolClient,
  gameIdRef: string,
  communityIdInput: string | null,
): Promise<ResolveInviteCommunityResult> {
  const game = await resolveGameRef(gameIdRef);
  if (!game?.published) {
    return { error: "unknown_game" };
  }
  let communityId = communityIdInput;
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
      return { error: "community_game_mismatch" };
    }
  }
  return { communityId, gameId: game.id };
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

export async function insertInvite(client: PoolClient, input: CreateInviteInput): Promise<InsertInviteResult> {
  const resolved = await resolveInviteTargetCommunityId(client, input.gameIdRef, input.communityId);
  if ("error" in resolved) {
    return { error: resolved.error };
  }
  const communityId = resolved.communityId;

  for (let attempt = 0; attempt < 12; attempt++) {
    const code = generateInviteCode();
    await client.query("SAVEPOINT invite_code_insert");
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
        await client.query("ROLLBACK TO SAVEPOINT invite_code_insert");
        return { error: "insert_failed" };
      }
      await client.query("RELEASE SAVEPOINT invite_code_insert");
      const row = await loadInviteById(client, id);
      if (!row) {
        return { error: "insert_failed" };
      }
      return { row };
    } catch (err: unknown) {
      await client.query("ROLLBACK TO SAVEPOINT invite_code_insert");
      if (isUniqueViolation(err)) {
        continue;
      }
      throw err;
    }
  }
  return { error: "code_collision" };
}