import type { PoolClient } from "pg";

import { mintDeviceToken } from "../auth/deviceToken.js";

/** Revoke only this player's active credential on the install, then mint a fresh row. */
export async function rotatePlayerDeviceCredential(
  client: PoolClient,
  householdId: string,
  playerId: string,
  deviceUuid: string,
): Promise<string> {
  const { token, tokenHash } = mintDeviceToken();
  await client.query(
    `UPDATE device_credentials
     SET revoked_at = now()
     WHERE device_install_id = $1::uuid
       AND player_profile_id = $2::uuid
       AND revoked_at IS NULL`,
    [deviceUuid, playerId],
  );
  await client.query(
    `INSERT INTO device_credentials (
       household_id, player_profile_id, token_hash, device_install_id
     ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
    [householdId, playerId, tokenHash, deviceUuid],
  );
  await client.query(
    `INSERT INTO player_devices (player_profile_id, device_install_id, platform)
     VALUES ($1::uuid, $2::uuid, 'ios')
     ON CONFLICT (player_profile_id, device_install_id) DO UPDATE SET last_seen_at = now()`,
    [playerId, deviceUuid],
  );
  return token;
}

/** Mint credential for a new player without revoking sibling tokens on the same install. */
export async function insertPlayerDeviceCredential(
  client: PoolClient,
  householdId: string,
  playerId: string,
  deviceUuid: string,
): Promise<string> {
  const { token, tokenHash } = mintDeviceToken();
  await client.query(
    `INSERT INTO device_credentials (
       household_id, player_profile_id, token_hash, device_install_id
     ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
    [householdId, playerId, tokenHash, deviceUuid],
  );
  await client.query(
    `INSERT INTO player_devices (player_profile_id, device_install_id, platform)
     VALUES ($1::uuid, $2::uuid, 'ios')
     ON CONFLICT (player_profile_id, device_install_id) DO UPDATE SET last_seen_at = now()`,
    [playerId, deviceUuid],
  );
  return token;
}
