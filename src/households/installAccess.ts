import type { Pool, PoolClient } from "pg";

type DbQueryable = Pick<Pool, "query">;

/** Serialize with concurrent claim revoke / claim on the same install. */
export async function lockDeviceInstallClaimsForShare(
  client: PoolClient,
  deviceUuid: string,
): Promise<void> {
  await client.query(
    `SELECT device_install_id FROM device_install_claims
     WHERE device_install_id = $1::uuid
     FOR SHARE`,
    [deviceUuid],
  );
}

/** Install is tied to a household via claim row or any active credential on that install. */
export async function deviceInstallBelongsToHousehold(
  db: DbQueryable,
  deviceUuid: string,
  householdId: string,
): Promise<boolean> {
  const res = await db.query<{ ok: number }>(
    `SELECT 1 AS ok
     WHERE EXISTS (
       SELECT 1 FROM device_install_claims
       WHERE device_install_id = $1::uuid AND household_id = $2::uuid
     ) OR EXISTS (
       SELECT 1 FROM device_credentials
       WHERE device_install_id = $1::uuid
         AND household_id = $2::uuid
         AND revoked_at IS NULL
     )
     LIMIT 1`,
    [deviceUuid, householdId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function loadCredentialBoundInstall(
  db: DbQueryable,
  credentialId: string,
): Promise<string | null> {
  const res = await db.query<{ device_install_id: string | null }>(
    `SELECT device_install_id::text FROM device_credentials WHERE id = $1::uuid LIMIT 1`,
    [credentialId],
  );
  const install = res.rows[0]?.device_install_id;
  return install ?? null;
}
