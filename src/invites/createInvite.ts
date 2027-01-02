import type { PoolClient } from "pg";

import { isActiveCommunityMember } from "../communities/activeMembership.js";
import { resolveGameRef } from "../games/resolveGame.js";
import { generateInviteCode } from "./generateInviteCode.js";
import { loadInviteById } from "./inviteShared.js";

export type InviteCreateResolvedTarget = {
  communityId: string | null;
  gameId: string;
};

export type CreateInviteInput = {
  householdId: string;
  createdByPlayerProfileId: string;
  maxUses: number | null;
  expiresAt: Date | null;
  /** Community and game ids from route-level resolution (must match membership checks). */
  resolvedTarget: InviteCreateResolvedTarget;
};

export type InsertInviteResult =
  | { row: NonNullable<Awaited<ReturnType<typeof loadInviteById>>> }
  | { error: "insert_failed" | "code_collision" };

export type ResolveInviteCreateTargetResult =
  | InviteCreateResolvedTarget
  | { error: "unknown_game" | "community_game_mismatch" | "forbidden" };

/**
 * Resolve which community (if any) an invite will target for create.
 * Explicit `communityId` must be linked to the game and the player must be an active member.
 * When omitted, picks the first linked community (by id) where the player is an active member;
 * if the game has links but the player belongs to none, returns `forbidden`.
 * When the game has no `community_games` rows, the invite is household-scoped (`null`).
 */
export async function resolveInviteCreateTarget(
  client: PoolClient,
  gameIdRef: string,
  communityIdInput: string | null,
  playerProfileId: string,
): Promise<ResolveInviteCreateTargetResult> {
  const game = await resolveGameRef(gameIdRef);
  if (!game?.published) {
    return { error: "unknown_game" };
  }

  if (communityIdInput) {
    const linked = await client.query<{ visibility: string }>(
      `SELECT c.visibility FROM community_games cg
       INNER JOIN communities c ON c.id = cg.community_id AND c.deleted_at IS NULL
       WHERE cg.community_id = $1::uuid AND cg.game_id = $2::uuid
       LIMIT 1`,
      [communityIdInput, game.id],
    );
    if (!linked.rowCount) {
      return { error: "community_game_mismatch" };
    }
    if (linked.rows[0]?.visibility === "private") {
      return { error: "forbidden" };
    }
    if (!(await isActiveCommunityMember(client, communityIdInput, playerProfileId))) {
      return { error: "forbidden" };
    }
    return { communityId: communityIdInput, gameId: game.id };
  }

  const memberPick = await client.query<{ community_id: string }>(
    `SELECT cg.community_id::text
     FROM community_games cg
     INNER JOIN communities c ON c.id = cg.community_id AND c.visibility = 'public' AND c.deleted_at IS NULL
     INNER JOIN community_memberships cm
       ON cm.community_id = cg.community_id
       AND cm.player_profile_id = $2::uuid
       AND cm.left_at IS NULL
     WHERE cg.game_id = $1::uuid
     ORDER BY cg.community_id
     LIMIT 1`,
    [game.id, playerProfileId],
  );
  if (memberPick.rows[0]) {
    return { communityId: memberPick.rows[0].community_id, gameId: game.id };
  }

  const publicLink = await client.query(
    `SELECT 1 FROM community_games cg
     INNER JOIN communities c ON c.id = cg.community_id AND c.visibility = 'public' AND c.deleted_at IS NULL
     WHERE cg.game_id = $1::uuid
     LIMIT 1`,
    [game.id],
  );
  if ((publicLink.rowCount ?? 0) > 0) {
    return { error: "forbidden" };
  }

  return { communityId: null, gameId: game.id };
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

export async function insertInvite(client: PoolClient, input: CreateInviteInput): Promise<InsertInviteResult> {
  const communityId = input.resolvedTarget.communityId;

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
