import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import { validatePrivateGroupName } from "../../internal/privacy/validatePrivateGroupName.js";
import { resolveGameRef } from "../games/resolveGame.js";

export type GroupCreatePayload = {
  kind: "challenge";
  name: string;
  game_ids: string[];
};

export type TeamCreatePayload = {
  kind: "team";
  name: string;
  game_ids: string[];
};

function uniqueSlug(): string {
  return `grp-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

async function resolvePublishedGameIds(client: PoolClient, refs: string[]): Promise<string[] | "unknown"> {
  const ids: string[] = [];
  for (const ref of refs) {
    const game = await resolveGameRef(ref);
    if (!game?.published) {
      return "unknown";
    }
    ids.push(game.id);
  }
  return ids;
}

export async function insertChallengeCommunity(
  client: PoolClient,
  ownerPlayerProfileId: string,
  payload: GroupCreatePayload,
): Promise<{ communityId: string } | { error: "validation"; message: string } | { error: "unknown_game" }> {
  const nameCheck = validatePrivateGroupName(payload.name);
  if (!nameCheck.ok) {
    return { error: "validation", message: nameCheck.message };
  }
  if (!Array.isArray(payload.game_ids) || payload.game_ids.length < 1) {
    return { error: "validation", message: "game_ids must include at least one published game id or slug" };
  }
  const gameIds = await resolvePublishedGameIds(client, payload.game_ids);
  if (gameIds === "unknown") {
    return { error: "unknown_game" };
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = uniqueSlug();
    try {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO communities (
           slug, name, kind, visibility, owner_player_profile_id
         ) VALUES ($1, $2, 'challenge', 'private', $3::uuid)
         RETURNING id::text`,
        [slug, nameCheck.normalized, ownerPlayerProfileId],
      );
      const communityId = inserted.rows[0]?.id;
      if (!communityId) {
        return { error: "validation", message: "Create failed" };
      }
      for (const gameId of gameIds) {
        await client.query(
          `INSERT INTO community_games (community_id, game_id) VALUES ($1::uuid, $2::uuid)`,
          [communityId, gameId],
        );
      }
      await client.query(
        `INSERT INTO community_memberships (community_id, player_profile_id, role, left_at)
         VALUES ($1::uuid, $2::uuid, 'owner', NULL)
         ON CONFLICT (community_id, player_profile_id)
         DO UPDATE SET role = 'owner', left_at = NULL`,
        [communityId, ownerPlayerProfileId],
      );
      return { communityId };
    } catch (err: unknown) {
      if ((err as { code?: string }).code === "23505") {
        continue;
      }
      throw err;
    }
  }
  return { error: "validation", message: "Create failed" };
}

export async function insertTeamCommunity(
  client: PoolClient,
  coachParentAccountId: string,
  payload: TeamCreatePayload,
): Promise<{ communityId: string } | { error: "validation"; message: string } | { error: "unknown_game" }> {
  const nameCheck = validatePrivateGroupName(payload.name);
  if (!nameCheck.ok) {
    return { error: "validation", message: nameCheck.message };
  }
  if (!Array.isArray(payload.game_ids) || payload.game_ids.length < 1) {
    return { error: "validation", message: "game_ids must include at least one published game id or slug" };
  }
  const gameIds = await resolvePublishedGameIds(client, payload.game_ids);
  if (gameIds === "unknown") {
    return { error: "unknown_game" };
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = uniqueSlug();
    try {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO communities (
           slug, name, kind, visibility, coach_parent_account_id
         ) VALUES ($1, $2, 'team', 'private', $3::uuid)
         RETURNING id::text`,
        [slug, nameCheck.normalized, coachParentAccountId],
      );
      const communityId = inserted.rows[0]?.id;
      if (!communityId) {
        return { error: "validation", message: "Create failed" };
      }
      for (const gameId of gameIds) {
        await client.query(
          `INSERT INTO community_games (community_id, game_id) VALUES ($1::uuid, $2::uuid)`,
          [communityId, gameId],
        );
      }
      return { communityId };
    } catch (err: unknown) {
      if ((err as { code?: string }).code === "23505") {
        continue;
      }
      throw err;
    }
  }
  return { error: "validation", message: "Create failed" };
}

export function parseGroupCreateBody(raw: unknown):
  | { ok: true; body: GroupCreatePayload | TeamCreatePayload }
  | { ok: false; message: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const body = raw as { kind?: unknown; name?: unknown; game_ids?: unknown };
  if (body.kind !== "challenge" && body.kind !== "team") {
    return { ok: false, message: "kind must be challenge or team" };
  }
  if (typeof body.name !== "string") {
    return { ok: false, message: "name is required" };
  }
  if (!Array.isArray(body.game_ids) || body.game_ids.length < 1) {
    return { ok: false, message: "game_ids must be a non-empty array" };
  }
  const gameIds: string[] = [];
  for (const g of body.game_ids) {
    if (typeof g !== "string" || !g.trim()) {
      return { ok: false, message: "game_ids entries must be non-empty strings" };
    }
    gameIds.push(g.trim());
  }
  return {
    ok: true,
    body: { kind: body.kind, name: body.name, game_ids: gameIds },
  };
}
