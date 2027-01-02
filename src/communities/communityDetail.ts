import type { Pool } from "pg";

import { loadActiveMembershipCommunityIds } from "./activeMembership.js";
import { loadCommunityAccessRow, viewerMaySeeCommunity } from "./communityAccess.js";
import { loadCommunityPublicView } from "./communityVisibility.js";

export type CommunityDetailPayload = {
  id: string;
  slug: string;
  name: string;
  visible_member_count: number;
  current_leader: Awaited<ReturnType<typeof loadCommunityPublicView>>["current_leader"];
  members: Awaited<ReturnType<typeof loadCommunityPublicView>>["members"];
  is_member?: boolean;
};

/** Shared shape for GET detail and owner PATCH rename. */
export async function loadCommunityDetailPayload(
  pool: Pool,
  communityId: string,
  viewerPlayerProfileId: string | null,
): Promise<{ community: CommunityDetailPayload } | null> {
  const access = await loadCommunityAccessRow(pool, communityId);
  if (!access || !(await viewerMaySeeCommunity(pool, access, viewerPlayerProfileId))) {
    return null;
  }
  const { visible_member_count, current_leader, members } = await loadCommunityPublicView(
    pool,
    communityId,
    { viewerPlayerProfileId },
  );
  const community: CommunityDetailPayload = {
    id: access.id,
    slug: access.slug,
    name: access.name,
    visible_member_count,
    current_leader,
    members,
  };
  if (viewerPlayerProfileId) {
    const activeIds = await loadActiveMembershipCommunityIds(pool, viewerPlayerProfileId);
    community.is_member = activeIds.has(communityId);
  }
  return { community };
}
