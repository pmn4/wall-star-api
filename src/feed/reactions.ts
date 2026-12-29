import type { Pool } from "pg";

import type { DevicePrincipal } from "../auth/deviceToken.js";
import { ApiError, ApiErrorCode } from "../errors.js";
import { isFeedEventPubliclyVisible } from "./feedVisibility.js";
import { isAllowedFeedReactionKey } from "./tauntCatalog.js";

export type ReactionBody = {
  reaction_key?: unknown;
  [key: string]: unknown;
};

export type FeedReactionResult = {
  id: string;
  feed_event_id: string;
  reaction_key: string;
  reaction_counts: Record<string, number>;
};

/** Parse and validate reaction body; shared by route and idempotency double-run tests. */
export function parseReactionKey(body: ReactionBody): string {
  const raw = body.reaction_key;
  if (typeof raw !== "string") {
    throw new ApiError(ApiErrorCode.validation, "reaction_key is required", 400);
  }
  // Underscore-prefixed keys are ignored (client debug); they still participate in idempotency hashing.
  const extraKeys = Object.keys(body).filter((k) => k !== "reaction_key" && !k.startsWith("_"));
  if (extraKeys.length > 0) {
    throw new ApiError(ApiErrorCode.validation, "Unexpected fields in request body", 400);
  }
  const reactionKey = raw.trim();
  if (!reactionKey) {
    throw new ApiError(ApiErrorCode.validation, "reaction_key is required", 400);
  }
  if (!isAllowedFeedReactionKey(reactionKey)) {
    throw new ApiError(ApiErrorCode.validation, "Unknown reaction_key", 400);
  }
  return reactionKey;
}

async function loadReactionCounts(pool: Pool, feedEventId: string): Promise<Record<string, number>> {
  const res = await pool.query<{ reaction_key: string; count: string }>(
    `SELECT reaction_key, COUNT(*)::text AS count
     FROM feed_reactions
     WHERE feed_event_id = $1::uuid
     GROUP BY reaction_key`,
    [feedEventId],
  );
  const counts: Record<string, number> = {};
  for (const row of res.rows) {
    counts[row.reaction_key] = Number(row.count);
  }
  return counts;
}

/**
 * Upsert one reaction per (event, player, key). Idempotent under header replay / stale takeover.
 */
export async function upsertFeedReaction(
  pool: Pool,
  principal: DevicePrincipal,
  feedEventId: string,
  reactionKey: string,
): Promise<FeedReactionResult> {
  const visible = await isFeedEventPubliclyVisible(pool, feedEventId);
  if (!visible) {
    throw new ApiError(ApiErrorCode.notFound, "Feed event not found", 404);
  }

  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO feed_reactions (feed_event_id, reactor_player_profile_id, reaction_key)
     VALUES ($1::uuid, $2::uuid, $3)
     ON CONFLICT (feed_event_id, reactor_player_profile_id, reaction_key)
     DO UPDATE SET reaction_key = EXCLUDED.reaction_key
     RETURNING id::text`,
    [feedEventId, principal.playerProfileId, reactionKey],
  );
  const reactionId = inserted.rows[0]?.id;
  if (!reactionId) {
    throw new ApiError(ApiErrorCode.internal, "Reaction unavailable", 503);
  }

  const reaction_counts = await loadReactionCounts(pool, feedEventId);
  return {
    id: reactionId,
    feed_event_id: feedEventId,
    reaction_key: reactionKey,
    reaction_counts,
  };
}