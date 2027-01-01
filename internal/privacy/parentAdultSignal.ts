import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

/** True when the parent has a confirmed consent flow with Apple Declared Age Range 18+. */
export async function parentAccountHasAdultSignal(db: Db, parentAccountId: string): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM parent_consent_requests
     WHERE parent_account_id = $1::uuid
       AND confirmed_at IS NOT NULL
       AND revoked_at IS NULL
       AND adult_signal_source = 'apple_declared_age_range'
       AND adult_signal_value = '18+'
     LIMIT 1`,
    [parentAccountId],
  );
  return (res.rowCount ?? 0) > 0;
}
