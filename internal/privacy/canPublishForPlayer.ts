import type { Pool, PoolClient } from "pg";

import { isAllowUnverifiedU13Consent } from "../../src/config/allowUnverifiedU13Consent.js";
import { ConsentMethod, consentMethodSatisfiesUnder13Gate } from "./parentConsent.js";

type Db = Pool | PoolClient;

/** consent_method values that satisfy the under-13 household gate (legacy_stub never counts). */
export function consentMethodsPassingUnder13PublishGate(): string[] {
  const methods: string[] = [ConsentMethod.emailPlus, ConsentMethod.textPlus];
  if (isAllowUnverifiedU13Consent()) {
    methods.push(ConsentMethod.unverified);
  }
  return methods;
}

export async function householdPassesUnder13PublishGate(db: Db, householdId: string): Promise<boolean> {
  const allowed = consentMethodsPassingUnder13PublishGate();
  const res = await db.query(
    `SELECT 1 FROM parent_accounts
     WHERE household_id = $1::uuid
       AND consent_method = ANY($2::text[])
       AND (
         consent_method = 'unverified'
         OR consent_verified_at IS NOT NULL
       )
     LIMIT 1`,
    [householdId, allowed],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function householdHasCoppaVerifiedConsent(db: Db, householdId: string): Promise<boolean> {
  const res = await db.query<{ consent_method: string; consent_verified_at: Date | null }>(
    `SELECT consent_method, consent_verified_at FROM parent_accounts WHERE household_id = $1::uuid`,
    [householdId],
  );
  return res.rows.some(
    (row) => consentMethodSatisfiesUnder13Gate(row.consent_method) && row.consent_verified_at != null,
  );
}

export async function canPublishForPlayer(db: Db, playerProfileId: string): Promise<boolean> {
  const res = await db.query<{ is_under_13: boolean; household_id: string }>(
    `SELECT is_under_13, household_id::text
     FROM player_profiles WHERE id = $1::uuid LIMIT 1`,
    [playerProfileId],
  );
  const row = res.rows[0];
  if (!row) {
    return false;
  }
  if (!row.is_under_13) {
    return true;
  }
  return householdPassesUnder13PublishGate(db, row.household_id);
}

/** SQL predicate on alias `pp` (player_profiles); rebuilt when env flag changes. */
export function playerPassesPublishGateSql(): string {
  const list = consentMethodsPassingUnder13PublishGate().map((m) => `'${m}'`).join(", ");
  return `(NOT pp.is_under_13 OR EXISTS (
  SELECT 1 FROM parent_accounts pa_coppa
  WHERE pa_coppa.household_id = pp.household_id
    AND pa_coppa.consent_method IN (${list})
    AND (
      pa_coppa.consent_method = 'unverified'
      OR pa_coppa.consent_verified_at IS NOT NULL
    )
))`;
}
