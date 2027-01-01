import type { PoolClient } from "pg";

import { config } from "../config.js";
import { generateInviteCode } from "./generateInviteCode.js";
import { loadInviteById } from "./inviteShared.js";

const COMMUNITY_INVITE_MAX_USES = 100;
const COMMUNITY_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type InsertCommunityInviteInput = {
  householdId: string;
  communityId: string;
  createdByPlayerProfileId: string | null;
  maxUses?: number;
  expiresAt?: Date;
};

export function buildCommunityInviteUrl(code: string): string {
  const base = config.invites.communityInviteUrlBase.replace(/\/$/, "");
  return `${base}/${encodeURIComponent(code.toUpperCase())}`;
}

export async function insertCommunityPurposeInvite(
  client: PoolClient,
  input: InsertCommunityInviteInput,
): Promise<{ row: NonNullable<Awaited<ReturnType<typeof loadInviteById>>> } | { error: "insert_failed" }> {
  const maxUses = Math.min(input.maxUses ?? COMMUNITY_INVITE_MAX_USES, COMMUNITY_INVITE_MAX_USES);
  const expiresAt = input.expiresAt ?? new Date(Date.now() + COMMUNITY_INVITE_TTL_MS);

  for (let attempt = 0; attempt < 12; attempt++) {
    const code = generateInviteCode();
    await client.query("SAVEPOINT community_invite_insert");
    try {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO invites (
           code, household_id, community_id, max_uses, expires_at,
           created_by_player_profile_id, purpose
         ) VALUES ($1, $2::uuid, $3::uuid, $4, $5::timestamptz, $6::uuid, 'community')
         RETURNING id::text`,
        [
          code,
          input.householdId,
          input.communityId,
          maxUses,
          expiresAt,
          input.createdByPlayerProfileId,
        ],
      );
      const id = inserted.rows[0]?.id;
      if (!id) {
        await client.query("ROLLBACK TO SAVEPOINT community_invite_insert");
        return { error: "insert_failed" };
      }
      await client.query("RELEASE SAVEPOINT community_invite_insert");
      const row = await loadInviteById(client, id);
      if (!row) {
        return { error: "insert_failed" };
      }
      return { row };
    } catch (err: unknown) {
      await client.query("ROLLBACK TO SAVEPOINT community_invite_insert");
      if ((err as { code?: string }).code === "23505") {
        continue;
      }
      throw err;
    }
  }
  return { error: "insert_failed" };
}
