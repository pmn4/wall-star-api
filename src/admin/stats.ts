import { checkDatabase, getPool } from "../db.js";
import { config } from "../config.js";
import { recentRequestErrors } from "./requestLog.js";

export const processStartedAt = new Date();

export type AdminStats = {
  service: {
    status: "ok" | "degraded";
    uptimeSeconds: number;
    startedAt: string;
    nodeEnv: string;
  };
  deploy: {
    gitSha: string | null;
    herokuRelease: string | null;
  };
  database: {
    connected: boolean;
  };
  counts: {
    invites: number;
    inviteUses: number;
    setRecords: number;
    playerProfiles: number;
    playerDevices: number;
    idempotencyKeys: number;
    gamesPublished: number;
    auditLogs: number;
  };
  recentErrors: ReturnType<typeof recentRequestErrors>;
};

export async function fetchAdminStats(): Promise<AdminStats> {
  let dbConnected = false;
  try {
    dbConnected = await checkDatabase();
  } catch {
    dbConnected = false;
  }

  const counts = {
    invites: 0,
    inviteUses: 0,
    setRecords: 0,
    playerProfiles: 0,
    playerDevices: 0,
    idempotencyKeys: 0,
    gamesPublished: 0,
    auditLogs: 0,
  };

  if (dbConnected) {
    const pool = getPool();
    const result = await pool.query<{
      invites: string;
      invite_uses: string;
      set_records: string;
      player_profiles: string;
      player_devices: string;
      idempotency_keys: string;
      games_published: string;
      audit_logs: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM invites) AS invites,
        (SELECT COALESCE(SUM(use_count), 0)::text FROM invites) AS invite_uses,
        (SELECT COUNT(*)::text FROM set_records) AS set_records,
        (SELECT COUNT(*)::text FROM player_profiles) AS player_profiles,
        (SELECT COUNT(*)::text FROM player_devices) AS player_devices,
        (SELECT COUNT(*)::text FROM idempotency_keys) AS idempotency_keys,
        (SELECT COUNT(*)::text FROM games WHERE published = true) AS games_published,
        (SELECT COUNT(*)::text FROM audit_logs) AS audit_logs
    `);
    const row = result.rows[0];
    if (row) {
      counts.invites = Number(row.invites);
      counts.inviteUses = Number(row.invite_uses);
      counts.setRecords = Number(row.set_records);
      counts.playerProfiles = Number(row.player_profiles);
      counts.playerDevices = Number(row.player_devices);
      counts.idempotencyKeys = Number(row.idempotency_keys);
      counts.gamesPublished = Number(row.games_published);
      counts.auditLogs = Number(row.audit_logs);
    }
  }

  const uptimeSeconds = Math.floor((Date.now() - processStartedAt.getTime()) / 1000);

  return {
    service: {
      status: dbConnected ? "ok" : "degraded",
      uptimeSeconds,
      startedAt: processStartedAt.toISOString(),
      nodeEnv: config.nodeEnv,
    },
    deploy: {
      gitSha: config.deploy.gitSha,
      herokuRelease: config.deploy.herokuRelease,
    },
    database: { connected: dbConnected },
    counts,
    recentErrors: recentRequestErrors(20),
  };
}