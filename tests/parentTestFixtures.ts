import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { ConsentMethod } from "../internal/privacy/parentConsent.js";

export type ParentFixtureOptions = {
  /** When true, consent satisfies the COPPA hard gate for under-13 publishing. */
  coppaVerified?: boolean;
  displayName?: string;
};

export async function insertParentAccountFixture(
  pool: Pool,
  householdId: string,
  options: ParentFixtureOptions = {},
): Promise<string> {
  const parentId = randomUUID();
  const displayName = options.displayName ?? "Fixture Parent";
  if (options.coppaVerified) {
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, now())`,
      [parentId, householdId, displayName, ConsentMethod.paymentCardVerified],
    );
  } else {
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method)
       VALUES ($1::uuid, $2::uuid, $3, $4)`,
      [parentId, householdId, displayName, ConsentMethod.legacyStubUnverified],
    );
  }
  return parentId;
}