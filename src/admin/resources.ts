import { getPool } from "../db.js";

import { type Paginated, paginated, parseListQuery } from "./pagination.js";

export type AdminGameSummary = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  clientGameId: string | null;
  published: boolean;
  routineSlug: string | null;
  createdAt: string;
  sessionCount: number;
  setCount: number;
};

export type AdminGameDetail = AdminGameSummary & {
  routineId: string | null;
  routineTitle: string | null;
  communitySlugs: string[];
};

export type AdminCommunitySummary = {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  memberCount: number;
  gameCount: number;
};

export type AdminCommunityDetail = AdminCommunitySummary & {
  gameIds: string[];
  gameTitles: string[];
};

export type AdminInviteSummary = {
  id: string;
  code: string;
  householdId: string;
  communityId: string | null;
  communityName: string | null;
  maxUses: number | null;
  useCount: number;
  expiresAt: string | null;
  createdAt: string;
  status: "active" | "expired" | "exhausted";
};

export type AdminInviteDetail = AdminInviteSummary & {
  linkedGameClientId: string | null;
  linkedGameTitle: string | null;
};

export type AdminSetSummary = {
  id: string;
  clientSetId: string;
  uploadedAt: string;
  repCount: number;
  durationSeconds: number | null;
  publishedToLeaderboard: boolean;
  gameId: string;
  gameTitle: string;
  gameSlug: string;
  playerProfileId: string;
  playerDisplayName: string;
};

export type AdminSetDetail = AdminSetSummary & {
  gameSessionId: string;
  metadata: Record<string, unknown>;
};

export type AdminPlayerSummary = {
  id: string;
  displayName: string;
  householdId: string;
  isUnder13: boolean;
  birthYear: number | null;
  avatarEmoji: string | null;
  createdAt: string;
  deviceCount: number;
  setCount: number;
};

export type AdminPlayerDetail = AdminPlayerSummary & {
  devices: Array<{
    id: string;
    deviceInstallId: string;
    platform: string;
    lastSeenAt: string;
  }>;
};

export type AdminDeviceSummary = {
  id: string;
  deviceInstallId: string;
  platform: string;
  lastSeenAt: string;
  playerProfileId: string;
  playerDisplayName: string;
};

export type AdminAuditLogEntry = {
  id: string;
  householdId: string | null;
  actorType: string;
  actorId: string | null;
  action: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type ResourceActivity = {
  resourceType: string;
  resourceId: string;
  totals: Record<string, number>;
  series: {
    setsDaily: Array<{ bucket: string; count: number }>;
    sessionsDaily: Array<{ bucket: string; count: number }>;
    signupsDaily: Array<{ bucket: string; count: number }>;
  };
  recentAudit: AdminAuditLogEntry[];
};

function inviteStatus(row: {
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
}): "active" | "expired" | "exhausted" {
  if (row.expires_at && row.expires_at.getTime() < Date.now()) {
    return "expired";
  }
  if (row.max_uses === 0) {
    return "expired";
  }
  if (row.max_uses != null && row.max_uses > 0 && row.use_count >= row.max_uses) {
    return "exhausted";
  }
  return "active";
}

export async function listGames(
  query: Record<string, unknown>,
): Promise<Paginated<AdminGameSummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM games`);
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    slug: string;
    title: string;
    description: string | null;
    client_game_id: string | null;
    published: boolean;
    routine_slug: string | null;
    created_at: Date;
    session_count: string;
    set_count: string;
  }>(
    `SELECT g.id::text, g.slug, g.title, g.description, g.client_game_id, g.published,
            r.slug AS routine_slug, g.created_at,
            (SELECT COUNT(*)::text FROM game_sessions gs WHERE gs.game_id = g.id) AS session_count,
            (SELECT COUNT(*)::text FROM set_records sr
             JOIN game_sessions gs ON gs.id = sr.game_session_id
             WHERE gs.game_id = g.id) AS set_count
     FROM games g
     LEFT JOIN routines r ON r.id = g.routine_id
     ORDER BY g.published DESC, g.title ASC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items: AdminGameSummary[] = result.rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    clientGameId: row.client_game_id,
    published: row.published,
    routineSlug: row.routine_slug,
    createdAt: row.created_at.toISOString(),
    sessionCount: Number(row.session_count),
    setCount: Number(row.set_count),
  }));
  return paginated(items, total, limit, offset);
}

export async function getGameById(id: string): Promise<AdminGameDetail | null> {
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    slug: string;
    title: string;
    description: string | null;
    client_game_id: string | null;
    published: boolean;
    routine_id: string | null;
    routine_slug: string | null;
    routine_title: string | null;
    created_at: Date;
    session_count: string;
    set_count: string;
  }>(
    `SELECT g.id::text, g.slug, g.title, g.description, g.client_game_id, g.published,
            g.routine_id::text, r.slug AS routine_slug, r.title AS routine_title, g.created_at,
            (SELECT COUNT(*)::text FROM game_sessions gs WHERE gs.game_id = g.id) AS session_count,
            (SELECT COUNT(*)::text FROM set_records sr
             JOIN game_sessions gs ON gs.id = sr.game_session_id
             WHERE gs.game_id = g.id) AS set_count
     FROM games g
     LEFT JOIN routines r ON r.id = g.routine_id
     WHERE g.id = $1::uuid
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const communities = await pool.query<{ slug: string }>(
    `SELECT c.slug FROM communities c
     JOIN community_games cg ON cg.community_id = c.id
     WHERE cg.game_id = $1::uuid`,
    [id],
  );
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    clientGameId: row.client_game_id,
    published: row.published,
    routineId: row.routine_id,
    routineSlug: row.routine_slug,
    routineTitle: row.routine_title,
    createdAt: row.created_at.toISOString(),
    sessionCount: Number(row.session_count),
    setCount: Number(row.set_count),
    communitySlugs: communities.rows.map((c) => c.slug),
  };
}

export async function getGameActivity(id: string): Promise<ResourceActivity | null> {
  const game = await getGameById(id);
  if (!game) {
    return null;
  }
  const pool = getPool();
  const setsDaily = await pool.query<{ bucket: string; count: string }>(
    `SELECT to_char(date_trunc('day', sr.uploaded_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.game_id = $1::uuid
     GROUP BY 1
     ORDER BY 1 DESC
     LIMIT 30`,
    [id],
  );
  const sessionsDaily = await pool.query<{ bucket: string; count: string }>(
    `SELECT to_char(date_trunc('day', gs.started_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
            COUNT(*)::text AS count
     FROM game_sessions gs
     WHERE gs.game_id = $1::uuid
     GROUP BY 1
     ORDER BY 1 DESC
     LIMIT 30`,
    [id],
  );
  const repSum = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(sr.rep_count), 0)::text AS total
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     WHERE gs.game_id = $1::uuid`,
    [id],
  );
  const recentAudit = (await listAuditLogs({ limit: "10", offset: "0" })).items;
  return {
    resourceType: "game",
    resourceId: id,
    totals: {
      sessions: game.sessionCount,
      sets: game.setCount,
      totalReps: Number(repSum.rows[0]?.total ?? 0),
    },
    series: {
      setsDaily: setsDaily.rows.map((r) => ({ bucket: r.bucket, count: Number(r.count) })),
      sessionsDaily: sessionsDaily.rows.map((r) => ({ bucket: r.bucket, count: Number(r.count) })),
      signupsDaily: [],
    },
    recentAudit,
  };
}

export async function listCommunities(
  query: Record<string, unknown>,
): Promise<Paginated<AdminCommunitySummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM communities`);
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    slug: string;
    name: string;
    created_at: Date;
    member_count: string;
    game_count: string;
  }>(
    `SELECT c.id::text, c.slug, c.name, c.created_at,
            (SELECT COUNT(*)::text FROM community_memberships cm
             WHERE cm.community_id = c.id AND cm.left_at IS NULL) AS member_count,
            (SELECT COUNT(*)::text FROM community_games cg WHERE cg.community_id = c.id) AS game_count
     FROM communities c
     ORDER BY c.name ASC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    createdAt: row.created_at.toISOString(),
    memberCount: Number(row.member_count),
    gameCount: Number(row.game_count),
  }));
  return paginated(items, total, limit, offset);
}

export async function getCommunityById(id: string): Promise<AdminCommunityDetail | null> {
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    slug: string;
    name: string;
    created_at: Date;
    member_count: string;
    game_count: string;
  }>(
    `SELECT c.id::text, c.slug, c.name, c.created_at,
            (SELECT COUNT(*)::text FROM community_memberships cm
             WHERE cm.community_id = c.id AND cm.left_at IS NULL) AS member_count,
            (SELECT COUNT(*)::text FROM community_games cg WHERE cg.community_id = c.id) AS game_count
     FROM communities c
     WHERE c.id = $1::uuid
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const games = await pool.query<{ id: string; title: string }>(
    `SELECT g.id::text, g.title FROM games g
     JOIN community_games cg ON cg.game_id = g.id
     WHERE cg.community_id = $1::uuid`,
    [id],
  );
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    createdAt: row.created_at.toISOString(),
    memberCount: Number(row.member_count),
    gameCount: Number(row.game_count),
    gameIds: games.rows.map((g) => g.id),
    gameTitles: games.rows.map((g) => g.title),
  };
}

export async function listInvites(
  query: Record<string, unknown>,
): Promise<Paginated<AdminInviteSummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM invites`);
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    code: string;
    household_id: string;
    community_id: string | null;
    community_name: string | null;
    max_uses: number | null;
    use_count: number;
    expires_at: Date | null;
    created_at: Date;
  }>(
    `SELECT i.id::text, i.code, i.household_id::text, i.community_id::text,
            c.name AS community_name, i.max_uses, i.use_count, i.expires_at, i.created_at
     FROM invites i
     LEFT JOIN communities c ON c.id = i.community_id
     ORDER BY i.created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    code: row.code.toUpperCase(),
    householdId: row.household_id,
    communityId: row.community_id,
    communityName: row.community_name,
    maxUses: row.max_uses,
    useCount: row.use_count,
    expiresAt: row.expires_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    status: inviteStatus(row),
  }));
  return paginated(items, total, limit, offset);
}

export async function getInviteById(id: string): Promise<AdminInviteDetail | null> {
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    code: string;
    household_id: string;
    community_id: string | null;
    community_name: string | null;
    max_uses: number | null;
    use_count: number;
    expires_at: Date | null;
    created_at: Date;
    game_client_id: string | null;
    game_title: string | null;
  }>(
    `SELECT i.id::text, i.code, i.household_id::text, i.community_id::text,
            c.name AS community_name, i.max_uses, i.use_count, i.expires_at, i.created_at,
            COALESCE(g.client_game_id, g.slug) AS game_client_id,
            g.title AS game_title
     FROM invites i
     LEFT JOIN communities c ON c.id = i.community_id
     LEFT JOIN LATERAL (
       SELECT cg.game_id FROM community_games cg
       WHERE cg.community_id = i.community_id
       ORDER BY cg.game_id LIMIT 1
     ) cg ON true
     LEFT JOIN games g ON g.id = cg.game_id
     WHERE i.id = $1::uuid
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    code: row.code.toUpperCase(),
    householdId: row.household_id,
    communityId: row.community_id,
    communityName: row.community_name,
    maxUses: row.max_uses,
    useCount: row.use_count,
    expiresAt: row.expires_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    status: inviteStatus(row),
    linkedGameClientId: row.game_client_id,
    linkedGameTitle: row.game_title,
  };
}

export async function getInviteActivity(id: string): Promise<ResourceActivity | null> {
  const invite = await getInviteById(id);
  if (!invite) {
    return null;
  }
  const pool = getPool();
  const memberships = invite.communityId
    ? await pool.query<{ bucket: string; count: string }>(
        `SELECT to_char(date_trunc('day', cm.joined_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
                COUNT(*)::text AS count
         FROM community_memberships cm
         WHERE cm.community_id = $1::uuid
         GROUP BY 1
         ORDER BY 1 DESC
         LIMIT 30`,
        [invite.communityId],
      )
    : { rows: [] as Array<{ bucket: string; count: string }> };
  return {
    resourceType: "invite",
    resourceId: id,
    totals: {
      useCount: invite.useCount,
      maxUses: invite.maxUses ?? -1,
    },
    series: {
      setsDaily: [],
      sessionsDaily: [],
      signupsDaily: memberships.rows.map((r) => ({ bucket: r.bucket, count: Number(r.count) })),
    },
    recentAudit: [],
  };
}

export async function listSets(
  query: Record<string, unknown>,
): Promise<Paginated<AdminSetSummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM set_records`);
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    client_set_id: string;
    uploaded_at: Date;
    rep_count: number;
    duration_seconds: number | null;
    published_to_leaderboard: boolean;
    game_id: string;
    game_title: string;
    game_slug: string;
    player_profile_id: string;
    player_display_name: string;
  }>(
    `SELECT sr.id::text, sr.client_set_id::text, sr.uploaded_at, sr.rep_count, sr.duration_seconds,
            sr.published_to_leaderboard, g.id::text AS game_id, g.title AS game_title, g.slug AS game_slug,
            pp.id::text AS player_profile_id, pp.display_name AS player_display_name
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     JOIN games g ON g.id = gs.game_id
     JOIN player_profiles pp ON pp.id = gs.player_profile_id
     ORDER BY sr.uploaded_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    clientSetId: row.client_set_id,
    uploadedAt: row.uploaded_at.toISOString(),
    repCount: row.rep_count,
    durationSeconds: row.duration_seconds,
    publishedToLeaderboard: row.published_to_leaderboard,
    gameId: row.game_id,
    gameTitle: row.game_title,
    gameSlug: row.game_slug,
    playerProfileId: row.player_profile_id,
    playerDisplayName: row.player_display_name,
  }));
  return paginated(items, total, limit, offset);
}

export async function getSetById(id: string): Promise<AdminSetDetail | null> {
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    client_set_id: string;
    uploaded_at: Date;
    rep_count: number;
    duration_seconds: number | null;
    published_to_leaderboard: boolean;
    game_id: string;
    game_title: string;
    game_slug: string;
    player_profile_id: string;
    player_display_name: string;
    game_session_id: string;
    metadata: Record<string, unknown>;
  }>(
    `SELECT sr.id::text, sr.client_set_id::text, sr.uploaded_at, sr.rep_count, sr.duration_seconds,
            sr.published_to_leaderboard, g.id::text AS game_id, g.title AS game_title, g.slug AS game_slug,
            pp.id::text AS player_profile_id, pp.display_name AS player_display_name,
            sr.game_session_id::text, sr.metadata
     FROM set_records sr
     JOIN game_sessions gs ON gs.id = sr.game_session_id
     JOIN games g ON g.id = gs.game_id
     JOIN player_profiles pp ON pp.id = gs.player_profile_id
     WHERE sr.id = $1::uuid
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    clientSetId: row.client_set_id,
    uploadedAt: row.uploaded_at.toISOString(),
    repCount: row.rep_count,
    durationSeconds: row.duration_seconds,
    publishedToLeaderboard: row.published_to_leaderboard,
    gameId: row.game_id,
    gameTitle: row.game_title,
    gameSlug: row.game_slug,
    playerProfileId: row.player_profile_id,
    playerDisplayName: row.player_display_name,
    gameSessionId: row.game_session_id,
    metadata: row.metadata ?? {},
  };
}

export async function listPlayers(
  query: Record<string, unknown>,
): Promise<Paginated<AdminPlayerSummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM player_profiles`,
  );
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    display_name: string;
    household_id: string;
    is_under_13: boolean;
    birth_year: number | null;
    avatar_emoji: string | null;
    created_at: Date;
    device_count: string;
    set_count: string;
  }>(
    `SELECT pp.id::text, pp.display_name, pp.household_id::text, pp.is_under_13, pp.birth_year,
            pp.avatar_emoji, pp.created_at,
            (SELECT COUNT(*)::text FROM player_devices pd WHERE pd.player_profile_id = pp.id) AS device_count,
            (SELECT COUNT(*)::text FROM game_sessions gs
             JOIN set_records sr ON sr.game_session_id = gs.id
             WHERE gs.player_profile_id = pp.id) AS set_count
     FROM player_profiles pp
     ORDER BY pp.created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    householdId: row.household_id,
    isUnder13: row.is_under_13,
    birthYear: row.birth_year,
    avatarEmoji: row.avatar_emoji,
    createdAt: row.created_at.toISOString(),
    deviceCount: Number(row.device_count),
    setCount: Number(row.set_count),
  }));
  return paginated(items, total, limit, offset);
}

export async function getPlayerById(id: string): Promise<AdminPlayerDetail | null> {
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    display_name: string;
    household_id: string;
    is_under_13: boolean;
    birth_year: number | null;
    avatar_emoji: string | null;
    created_at: Date;
    device_count: string;
    set_count: string;
  }>(
    `SELECT pp.id::text, pp.display_name, pp.household_id::text, pp.is_under_13, pp.birth_year,
            pp.avatar_emoji, pp.created_at,
            (SELECT COUNT(*)::text FROM player_devices pd WHERE pd.player_profile_id = pp.id) AS device_count,
            (SELECT COUNT(*)::text FROM game_sessions gs
             JOIN set_records sr ON sr.game_session_id = gs.id
             WHERE gs.player_profile_id = pp.id) AS set_count
     FROM player_profiles pp
     WHERE pp.id = $1::uuid
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const devices = await pool.query<{
    id: string;
    device_install_id: string;
    platform: string;
    last_seen_at: Date;
  }>(
    `SELECT id::text, device_install_id::text, platform, last_seen_at
     FROM player_devices WHERE player_profile_id = $1::uuid
     ORDER BY last_seen_at DESC`,
    [id],
  );
  return {
    id: row.id,
    displayName: row.display_name,
    householdId: row.household_id,
    isUnder13: row.is_under_13,
    birthYear: row.birth_year,
    avatarEmoji: row.avatar_emoji,
    createdAt: row.created_at.toISOString(),
    deviceCount: Number(row.device_count),
    setCount: Number(row.set_count),
    devices: devices.rows.map((d) => ({
      id: d.id,
      deviceInstallId: d.device_install_id,
      platform: d.platform,
      lastSeenAt: d.last_seen_at.toISOString(),
    })),
  };
}

export async function listDevices(
  query: Record<string, unknown>,
): Promise<Paginated<AdminDeviceSummary>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM player_devices`,
  );
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    device_install_id: string;
    platform: string;
    last_seen_at: Date;
    player_profile_id: string;
    player_display_name: string;
  }>(
    `SELECT pd.id::text, pd.device_install_id::text, pd.platform, pd.last_seen_at,
            pp.id::text AS player_profile_id, pp.display_name AS player_display_name
     FROM player_devices pd
     JOIN player_profiles pp ON pp.id = pd.player_profile_id
     ORDER BY pd.last_seen_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    deviceInstallId: row.device_install_id,
    platform: row.platform,
    lastSeenAt: row.last_seen_at.toISOString(),
    playerProfileId: row.player_profile_id,
    playerDisplayName: row.player_display_name,
  }));
  return paginated(items, total, limit, offset);
}

export async function listAuditLogs(
  query: Record<string, unknown>,
): Promise<Paginated<AdminAuditLogEntry>> {
  const { limit, offset } = parseListQuery(query);
  const pool = getPool();
  const totalRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM audit_logs`);
  const total = Number(totalRes.rows[0]?.count ?? 0);
  const result = await pool.query<{
    id: string;
    household_id: string | null;
    actor_type: string;
    actor_id: string | null;
    action: string;
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT id::text, household_id::text, actor_type, actor_id, action, metadata, created_at
     FROM audit_logs
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const items = result.rows.map((row) => ({
    id: row.id,
    householdId: row.household_id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
  }));
  return paginated(items, total, limit, offset);
}