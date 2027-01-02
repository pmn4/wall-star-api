import type { Pool, PoolClient } from "pg";

import { isInviteUnavailable } from "../inviteEligibility.js";
import { COMMUNITY_NOT_DELETED_SQL } from "../communities/communitySql.js";

type Db = Pool | PoolClient;

export type InviteDbRow = {
  id: string;
  code: string;
  community_id: string | null;
  household_id: string;
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
  created_at: Date;
  created_by_player_profile_id: string | null;
  game_client_id: string | null;
  game_id: string | null;
  game_title: string | null;
  game_slug: string | null;
  community_name: string | null;
};

export function inviteStatusForRow(
  row: Pick<InviteDbRow, "expires_at" | "max_uses" | "use_count">,
): "pending" | "accepted" | "failed" | "expired" {
  if (isInviteUnavailable(row)) {
    if (row.expires_at && row.expires_at.getTime() < Date.now()) {
      return "expired";
    }
    if (row.max_uses != null && row.max_uses > 0 && row.use_count >= row.max_uses) {
      return "accepted";
    }
    return "expired";
  }
  return "pending";
}

function formatCreatedLabel(createdAt: Date): string {
  const diffMs = Date.now() - createdAt.getTime();
  const dayMs = 86_400_000;
  if (diffMs < dayMs) {
    return "Today";
  }
  if (diffMs < 2 * dayMs) {
    return "Yesterday";
  }
  return "Last week";
}

export function toPublicInviteJson(
  row: InviteDbRow,
  status: "pending" | "accepted" | "failed" | "expired",
  inviterName: string | null,
  lastErrorMessage: string | null = null,
): Record<string, unknown> {
  const gameID = row.game_client_id ?? row.game_slug ?? "game-team-wed";
  return {
    id: row.id,
    code: row.code.toUpperCase(),
    game_id: gameID,
    game_title: row.game_title ?? "Wall Star Challenge",
    inviter_name: inviterName,
    community_name: row.community_name ?? "Wall Star Open",
    status,
    last_error_message: lastErrorMessage,
    created_label: formatCreatedLabel(row.created_at),
  };
}

export function toHouseholdInviteJson(
  row: InviteDbRow,
  inviterName: string | null,
): Record<string, unknown> {
  const status = inviteStatusForRow(row);
  return {
    ...toPublicInviteJson(row, status, inviterName),
    use_count: row.use_count,
    max_uses: row.max_uses,
    expires_at: row.expires_at ? row.expires_at.toISOString() : null,
  };
}

const INVITE_GAME_JOIN = `
  LEFT JOIN communities c ON c.id = i.community_id AND c.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT cg.game_id
    FROM community_games cg
    WHERE cg.community_id = i.community_id
    ORDER BY cg.game_id
    LIMIT 1
  ) cg ON true
  LEFT JOIN games g ON g.id = cg.game_id`;

/** Community-scoped invites for soft-deleted groups behave like unknown codes (not expired). */
export async function inviteCommunityStillActive(
  db: Db,
  communityId: string | null,
): Promise<boolean> {
  if (!communityId) {
    return true;
  }
  const res = await db.query(
    `SELECT 1 FROM communities WHERE id = $1::uuid AND ${COMMUNITY_NOT_DELETED_SQL} LIMIT 1`,
    [communityId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function loadInviteByCode(db: Db, code: string): Promise<InviteDbRow | null> {
  const result = await db.query<InviteDbRow>(
    `SELECT i.id::text, i.code, i.community_id::text, i.household_id::text, i.expires_at, i.max_uses, i.use_count, i.created_at,
            i.created_by_player_profile_id::text,
            COALESCE(g.client_game_id, g.slug) AS game_client_id,
            g.id::text AS game_id,
            g.title AS game_title,
            g.slug AS game_slug,
            c.name AS community_name
     FROM invites i
     ${INVITE_GAME_JOIN}
     WHERE UPPER(i.code) = UPPER($1)
       AND (i.community_id IS NULL OR c.id IS NOT NULL)
     LIMIT 1`,
    [code],
  );
  return result.rows[0] ?? null;
}

export async function loadInviteById(db: Db, id: string): Promise<InviteDbRow | null> {
  const result = await db.query<InviteDbRow>(
    `SELECT i.id::text, i.code, i.community_id::text, i.household_id::text, i.expires_at, i.max_uses, i.use_count, i.created_at,
            i.created_by_player_profile_id::text,
            COALESCE(g.client_game_id, g.slug) AS game_client_id,
            g.id::text AS game_id,
            g.title AS game_title,
            g.slug AS game_slug,
            c.name AS community_name
     FROM invites i
     ${INVITE_GAME_JOIN}
     WHERE i.id = $1::uuid
       AND (i.community_id IS NULL OR c.id IS NOT NULL)
     LIMIT 1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function listHouseholdInvites(db: Db, householdId: string): Promise<InviteDbRow[]> {
  const result = await db.query<InviteDbRow>(
    `SELECT i.id::text, i.code, i.community_id::text, i.household_id::text, i.expires_at, i.max_uses, i.use_count, i.created_at,
            i.created_by_player_profile_id::text,
            COALESCE(g.client_game_id, g.slug) AS game_client_id,
            g.id::text AS game_id,
            g.title AS game_title,
            g.slug AS game_slug,
            c.name AS community_name
     FROM invites i
     ${INVITE_GAME_JOIN}
     WHERE i.household_id = $1::uuid
       AND i.purpose = 'household'
     ORDER BY i.created_at DESC, i.id DESC`,
    [householdId],
  );
  return result.rows;
}
