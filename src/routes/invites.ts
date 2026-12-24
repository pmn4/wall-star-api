import type { FastifyInstance } from "fastify";

import { getPool } from "../db.js";
import { ApiErrorCode, errorBody } from "../errors.js";

type InviteRow = {
  id: string;
  code: string;
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
  game_client_id: string | null;
  game_title: string | null;
  game_slug: string | null;
  community_name: string | null;
};

function inviteExpired(row: InviteRow): boolean {
  if (row.expires_at && row.expires_at.getTime() < Date.now()) {
    return true;
  }
  if (row.max_uses != null && row.max_uses > 0 && row.use_count >= row.max_uses) {
    return false;
  }
  if (row.max_uses === 0) {
    return true;
  }
  return false;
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

async function loadInviteByCode(code: string): Promise<(InviteRow & { created_at: Date }) | null> {
  const pool = getPool();
  const result = await pool.query<InviteRow & { created_at: Date }>(
    `SELECT i.id, i.code, i.expires_at, i.max_uses, i.use_count, i.created_at,
            COALESCE(g.client_game_id, g.slug) AS game_client_id,
            g.title AS game_title,
            g.slug AS game_slug,
            c.name AS community_name
     FROM invites i
     LEFT JOIN communities c ON c.id = i.community_id
     LEFT JOIN LATERAL (
       SELECT cg.game_id
       FROM community_games cg
       WHERE cg.community_id = i.community_id
       ORDER BY cg.game_id
       LIMIT 1
     ) cg ON true
     LEFT JOIN games g ON g.id = cg.game_id
     WHERE UPPER(i.code) = UPPER($1)
     LIMIT 1`,
    [code],
  );
  if (!result.rowCount) {
    return null;
  }
  return result.rows[0] ?? null;
}

function toInvitePayload(
  row: InviteRow & { created_at: Date },
  status: "pending" | "accepted" | "failed" | "expired",
  lastErrorMessage: string | null = null,
): Record<string, unknown> {
  const gameID = row.game_client_id ?? row.game_slug ?? "game-team-wed";
  return {
    id: row.id,
    code: row.code.toUpperCase(),
    game_id: gameID,
    game_title: row.game_title ?? "Wall Star Challenge",
    inviter_name: "Maya R.",
    community_name: row.community_name ?? "Wall Star Open",
    status,
    last_error_message: lastErrorMessage,
    created_label: formatCreatedLabel(row.created_at),
  };
}

export async function registerInviteRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/invites/resolve/:code", async (request, reply) => {
    const { code } = request.params as { code: string };
    try {
      const row = await loadInviteByCode(code);
      if (!row) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
        return;
      }
      if (inviteExpired(row)) {
        void reply.status(410).send({
          ...errorBody(ApiErrorCode.inviteExpired, "This invite link has expired."),
          invite: toInvitePayload(row, "expired", "This challenge ended."),
        });
        return;
      }
      void reply.send({ invite: toInvitePayload(row, "pending") });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite lookup unavailable"));
    }
  });

  app.post("/v1/invites/:id/retry", async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const pool = getPool();
      const byId = await pool.query<InviteRow & { created_at: Date }>(
        `SELECT i.id, i.code, i.expires_at, i.max_uses, i.use_count, i.created_at,
                COALESCE(g.client_game_id, g.slug) AS game_client_id,
                g.title AS game_title,
                g.slug AS game_slug,
                c.name AS community_name
         FROM invites i
         LEFT JOIN communities c ON c.id = i.community_id
         LEFT JOIN LATERAL (
           SELECT cg.game_id FROM community_games cg
           WHERE cg.community_id = i.community_id
           ORDER BY cg.game_id LIMIT 1
         ) cg ON true
         LEFT JOIN games g ON g.id = cg.game_id
         WHERE i.id = $1`,
        [id],
      );
      if (!byId.rowCount || !byId.rows[0]) {
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Invite not found"));
        return;
      }
      const row = byId.rows[0];
      if (inviteExpired(row)) {
        void reply.status(410).send(errorBody(ApiErrorCode.inviteExpired, "Invite expired"));
        return;
      }
      void reply.send({ invite: toInvitePayload(row, "pending") });
    } catch {
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Invite retry unavailable"));
    }
  });
}